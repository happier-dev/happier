import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema } from '@happier-dev/protocol';
import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { connect } from 'node:net';
import { request as requestHttp } from 'node:http';
import {
  IROH_MACHINE_ADMISSION_PATH,
  IROH_MACHINE_APPLICATION_CAPABILITY_HEADER,
  IROH_MACHINE_APPLICATION_PORT_HEADER,
  IROH_MACHINE_REMOTE_ENDPOINT_HEADER,
} from '@happier-dev/iroh-native/node';
import { createPeerMediationLoopbackApp } from '@/daemon/peer/mediation/loopback/server';
import { checkRunnerBrokerNonInferenceReadiness } from '@/ephemeralRunner/runnerBrokerReadinessClient';
import { installationRecipientAnswerFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { randomBytes } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { getActionSpec, projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionSpawnNewInputV2Schema, projectSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { withRestrictedMachineStartupClient } from '@/daemon/testkit/restrictedMachineStartup.testkit';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { commitDaemonLaunchSession } from '../spawn/commitDaemonLaunchSession';
import type { WorkflowSessionStartup } from '../workflows/sessionStepExecutor';
import { logger } from '@/ui/logger';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createServer } from 'node:http';
import { Server as SocketServer } from 'socket.io';
import { decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import axios from 'axios';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiClient } from '@/api/api';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as machineTransport from '@/session/transport/rpc/machineRpc';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import { createProjectDefinitionAction, registerProjectDefinitionHandlers } from '@/rpc/handlers/projectDefinitions';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createDeferred } from '@/testkit/async/deferred';
import { configuration, reloadConfiguration } from '@/configuration';
import { commitMachineContentRootToCredentials, readStoredCredentials, updateSettings, writeCredentialsDataKey, writeStoredCredentialsForServerId } from '@/persistence';
import { readOrCreateInstallationIdentity, readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import * as restrictedFirstStart from '@/daemon/workflows/runInstalledRestrictedWorkflowFirstStart';
import { createRetainedArmedWorkflowFixture } from '@/daemon/workflows/retainedArmedWorkflow.testkit';
import type { WorkflowClaimForCoordination } from '@/daemon/workflows/worker';
import { createMachineRoleActivationRuntime } from '../roles/machineRoleActivation';
import { readVoiceInferencePaths } from '../voiceInference/voiceInferencePaths';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { activateSessionsRoleForMachineClient } from '@/daemon/testkit/sessionsRole.testkit';
import { DaemonExecutionRunListResponseSchema } from '@happier-dev/protocol/daemon/executionRuns';
import { writeExecutionRunMarker, removeExecutionRunMarker } from '../executionRunRegistry';
import * as processCensus from '@/processes/census/processCensus';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { dispatchOriginalAccountAction, resolveExternalActionRootInvocationAuthority, verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { startConnectedAutomationWorker } from '../automation/automationWorker.testkit';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import {
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionMachineBootstrapV1Schema,
  ExternalActionRequestEnvelopeV1Schema,
  ExternalActionResponseEnvelopeV1Schema,
  bindExternalActionExecutionAuthorizationHttpPathV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';

import {
  type MachineLiveStreamFrameV1,
  type WorkspaceSyncRuntimeReadinessV1,
  type WorkspaceSyncStatusV1,
} from '@happier-dev/protocol';
import type { DaemonState } from '@/api/types';
import { ApiMachineClient } from '@/api/apiMachine';
import { decryptLegacy, encryptLegacy } from '@/api/encryption';
import type { ManagedConnectionState } from '@happier-dev/connection-supervisor';
import { createLocalServicesDaemonRuntime } from '../local/services/runtime';
import type { LocalServiceListenerFact } from '../local/services/inventory/scanner';

import type { MachineLiveStreamCaptureAdapter } from '../peer/mediation/stream/captureAdapter';
import { createMachineLiveStreamCaptureRegistry } from '../peer/mediation/stream/captureRegistry';
import { createMachineLiveStreamRelayTerminator } from '../peer/mediation/stream/relay';
import type {
  AutomationWorkerHandle,
  startAutomationWorker,
} from '../automation/automationWorker';
import { cleanupAndShutdown } from '../lifecycle/cleanupAndShutdown';
import { createServerFeaturesSnapshotStore } from '@/features/serverFeaturesSnapshotStore';
import { isWorkflowRuntimeEnabled } from '../automation/workflowFeatureGate';
import type { WorkflowCoordinatorResult } from '../workflows/coordinator';

import { createDaemonMachineBootstrapRuntime, createProjectFiniteSourceManifestInspector,
  createTrustedWorkflowSessionStartup, reportRestrictedWorkflowFirstStartResult } from './createDaemonMachineBootstrapRuntime';
import { createBeforeShutdownDrain } from '../lifecycle/createBeforeShutdownDrain';
import { createDaemonAdmissionDrain } from '../lifecycle/admissionDrain';
import { bootstrapMachineSyncRuntime, retireMachineSyncRuntimeAttempt } from '../machine/bootstrapMachineSyncRuntime';
import { createPurposeTargetResolver } from '../connectedServices/purposeBindings/resolveTarget';
import { plainShareAdmission } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { DaemonProviderTeamCredentialBrokerEligibilityResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { MUSE_ACCOUNT_SERVICE, museAccountDescriptor } from '../../../../../packages/plugins/muse/src/connectedAccounts/declarations';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { getMachineFinitePolicyV1 } from '@happier-dev/protocol/machines/machineFinitePolicyV1';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { DaemonVoiceInferenceStatusResponseSchema } from '@happier-dev/protocol/daemon/voiceInference';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { createWorkflowAccountRunActionOwner, materializeWorkflowAcceptedSnapshotV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol';
import { DiscussionMachinePublicationV2Schema, DISCUSSION_AGENT_POST_EVENT_V1 } from '@happier-dev/protocol/discussions/api';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionMessageReplyAccountMutationV1Schema, type SessionMessageReplyProgressV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from '../workflows/workflowRunStorage.testkit';
import { createWorkflowRunRecoveryReader } from '../workflows/recovery';
import { createWorkflowDiscussionResultPublisher } from '../workflows/workflowDiscussionPublication';
import { buildWorkflowActionContext } from '../workflows/workflowActionContext';
import { createDiscussionReplyReturnPublisher } from '@/discussions/discussionReplyReturnPublisher';
import { createApprovedDiscussionAgentPublisher } from '@/discussions/approvedDiscussionAgentPublisher';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from '../externalActions/daemonExternalActionTargetResolver';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { setActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { WorkflowInvocationGetRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { AutomationTriggerIdSchema, AutomationV3WorkerClaimResponseSchema, DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol';
import { createProductionWorkflowRunCoordinator } from '../workflows/production';
import { AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED } from '../../../../../packages/protocol/src/automations/automationTemplateV02.testFixtures';
import { requesterSessionCredentialPath } from '../sessionEncryption/requesterSessionCustody';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const custodyRenameBarrier = vi.hoisted(() => ({
  beforeRename: undefined as ((source: string, target: string) => Promise<void>) | undefined,
}));
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rename: async (...args: Parameters<typeof fs.rename>) => {
    if (typeof args[0] === 'string' && typeof args[1] === 'string')
      await custodyRenameBarrier.beforeRename?.(args[0], args[1]);
    return await fs.rename(...args);
  } };
});

const automationWorkerMocks = vi.hoisted(() => ({
  startAutomationWorker: vi.fn(),
}));

vi.mock('../automation/automationWorker', () => ({
  startAutomationWorker: automationWorkerMocks.startAutomationWorker,
}));

// Home boundary: requester admission reads the Home server and opens its sealed Settings.
// A test sets `admitted` to stand in for an answered Home; otherwise the real adapter runs.
const homeAdmission = vi.hoisted(() => ({
  admitted: null as null | Readonly<Record<string, unknown>>,
  cleanupOnFailure: vi.fn(async () => {}),
}));
vi.mock('../sessionEncryption/requesterSessionCredentials', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sessionEncryption/requesterSessionCredentials')>();
  return {
    ...actual,
    readRequesterMachineAdmissionCurrent: async (input: Parameters<typeof actual.readRequesterMachineAdmissionCurrent>[0]) => (
      homeAdmission.admitted
        ? { actorAccountId: input.attribution.accountId, custodianAccountId: input.attribution.accountId } as never
        : await actual.readRequesterMachineAdmissionCurrent(input)),
    prepareRequesterSessionBootstrap: async (input: Parameters<typeof actual.prepareRequesterSessionBootstrap>[0]) => (
      homeAdmission.admitted
        ? { admitted: homeAdmission.admitted, cleanupOnFailure: homeAdmission.cleanupOnFailure } as never
        : await actual.prepareRequesterSessionBootstrap(input)),
  };
});

/** An admitted Run's requester and the saved Settings operation its Home answers with. */
function admitWorkflowRequester() {
  const savedSecretOperationContext = { serverHttpBaseUrl: 'https://home.test' };
  homeAdmission.admitted = { savedSecretOperationContext, isCurrent: async () => true };
  homeAdmission.cleanupOnFailure.mockClear();
  const requester = {
    credentials: { token: 'requester-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(9) } },
    attribution: { serverId: configuration.activeServerId, accountId: 'account_1', machineId: 'machine_1', installationId: 'installation_1' },
  } as const;
  return { savedSecretOperationContext, requester };
}

const deviceLocalSecretStorage = {
  sealJson: vi.fn(() => 'sealed'),
  openJson: vi.fn(() => null),
  deriveOpaqueIdentity: vi.fn(() => 'a'.repeat(64)),
} as never;

function createBaseRuntimeParams(overrides: Partial<Parameters<typeof createDaemonMachineBootstrapRuntime>[0]> = {}) {
  const workspaceSyncHandoffAdapter = {
    prepare: vi.fn(),
    prepareBetween: vi.fn(),
    finalize: vi.fn(),
    commit: vi.fn(),
    abort: vi.fn(),
  };
  return {
    // Test fixture boundary: this test only inspects returned PMS config; API methods are not invoked.
    api: {
      machineSyncClient: vi.fn(),
    } as never,
    controlPort: 41233,
    credentials: {
      token: 'token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
    },
    deviceLocalSecretStorage,
    workspaceSyncHandoffAdapter,
    runtimeId: 'runtime_1',
    publicReleaseChannel: 'dev' as const,
    startupSource: 'manual',
    serviceLabel: undefined,
    transferRuntimeStatePublisher: null,
    spawnSessionForInternalResume: vi.fn(),
    spawnSession: vi.fn(),
    stopSession: vi.fn(),
    awaitAgentSessionOpen: vi.fn(),
    isSessionAlreadyRunning: vi.fn(),
    loadLocalSessionMetadataForHandoff: vi.fn(),
    beforeShutdown: vi.fn(),
    requestShutdown: vi.fn(),
    directPeerServerLifecycle: null,
    // Test fixture boundary: transfer registries are pass-through values and are not invoked by this test.
    directTransferRegistryHost: {} as never,
    daemonServerWorkScheduler: {} as never,
    setDaemonServerWorkOnline: vi.fn(),
    onMachineConnectionOnline: vi.fn(),
    reconcileConnectedServicesProjection: vi.fn(),
    isShuttingDown: () => false,
    ...overrides,
  } satisfies Parameters<typeof createDaemonMachineBootstrapRuntime>[0];
}

describe('createDaemonMachineBootstrapRuntime', () => {
  describe('trusted first-start Session custody', () => {
    async function admittedStartup(mode: 'plain' | 'e2ee', sessionId: string, slot?: { runId: string; invocationId: string; contentRoot: Uint8Array }) {
      const installation = await readOrCreateInstallationIdentity();
      const serverId = configuration.activeServerId;
      const homeId = 'srv_cliFixture';
      const machineId = 'installed-machine';
      const accountId = 'requester-account';
      const custodianAccountId = 'installed-account';
      const scope = { v: 1 as const, homeId, machineId, installationId: installation.installationId };
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: custodianAccountId, sid: 'installed-sign-in',
        restrictedMachine: { ...scope,
          ...(slot ? { managedEnrollment: { managedId: 'due-managed-machine', requestId: slot.runId } } : {}) }, provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      })).toString('base64url')}.signature`, encryption: null };
      const input = SessionSpawnNewInputV2Schema.parse({ creationKey: slot ? `workflow:${slot.runId}:${slot.invocationId}` : 'workflow:run:step',
        executionTarget: { serverId, machineId }, directory: { kind: 'path', path: process.cwd() },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        memoryEnabled: false });
      if (!input.creationKey) throw new Error('Missing fixture creation key');
      const binding = { serverIdentityId: homeId, accountId, authentication: { kind: 'account' as const, tokenEpoch: 1 },
        actionId: 'session.spawn_new' as const, requestId: input.creationKey,
        target: { kind: 'machine' as const, machineId } };
      const material = { type: 'dataKey' as const, machineKey: new Uint8Array(randomBytes(32)) };
      const envelope = mode === 'plain'
        ? ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: input.creationKey, target: binding.target, input })
        : sealExternalActionRequestV2({ binding, material, writePolicy: 'invocation', input,
          projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, randomBytes });
      const contentRoot = slot?.contentRoot ?? new Uint8Array(randomBytes(32));
      const key = await createResourceDataKey({ credentials: { encryption: { type: 'rotatedContent', contentRoot, recoveryLocator: new Uint8Array(32) } }, mode: 'e2ee', suite: 'self', purpose: 'session' });
      if (key.mode !== 'e2ee') throw new Error('Expected Session key');
      const dataKey = key.dataKey;
      const birth = { sessionId, sessionDataKey: encodeBase64(dataKey),
        dataEncryptionKey: key.dataEncryptionKey,
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: { type: 'contentRoot', contentRoot },
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
          ownerMetadata: { v: 1, workspace: { path: process.cwd(), host: 'requester' } }, randomBytes }) };
      const admittedAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-spawn', binding: {
          ...binding, custodianAccountId, admittedMachineRole: 'use', accountEncryptionMode: mode, machineId,
          installationId: installation.installationId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          ...(mode === 'e2ee' ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [] } : {}),
        } });
      const authorization = mode === 'plain' ? admittedAuthorization : sealManagedControllerActionCodecV1({
        authorization: admittedAuthorization, material, invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
        restrictedSessionBirth: birth,
        ...await readOwnInstallationRecipient(installation), randomBytes,
      });
      let admitted: Parameters<WorkflowSessionStartup>[0]['actionAdmission'];
      // Home admission and delivery are boundaries. The codec opener and carrier
      // retention in executeExternalAction are the real producer, not fixture writes.
      const response = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: 'session.spawn_new', envelope,
        principal: { accountId, authority: 'present_user', authentication: binding.authentication },
        currentMachineId: machineId, currentServerId: serverId, currentServerHttpBaseUrl: 'http://home.test',
        currentInstallationId: installation.installationId, externalActionMachineRequestPrivateKey: installation.privateKey,
        machineAdmission: { machineId, installationId: installation.installationId,
          actorAccountId: accountId, custodianAccountId, role: 'use', encryptionMode: mode },
        executionAuthorization: authorization, verifyExecutionAuthorization: async () => true,
        resolveTarget: async () => binding.target,
        executor: { execute: async (_actionId, decoded, context) => {
          if (!context) throw new Error('Missing admitted requester');
          admitted = { input: projectSessionSpawnNewActionInputV2(SessionSpawnNewInputV2Schema.parse(decoded)), context };
          return { ok: false, errorCode: 'cancelled', error: 'Fixture captures admission before launch' };
        } },
      });
      expect(response.kind).toBe('response');
      if (!admitted) throw new Error('The custodian producer did not admit the start');
      return { credentials, installation, scope, serverId, machineId, homeId, accountId, custodianAccountId,
        birth, dataKey, admitted };
    }

    it.each(['plain', 'e2ee'] as const)('observes requester-distinct %s birth through the canonical launch owner', async mode => {
      await withRestrictedMachineStartupClient(async installed => {
        onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
        const sessionId = 'requester-session';
        const f = await admittedStartup(mode, sessionId);
        const recoverySecret = new Uint8Array(randomBytes(32));
        const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
        const accountMlDsa65Pk = Buffer.from(accountMlDsa65PublicKey).toString('base64url');
        const recipient = { ...f.scope, accountId: f.custodianAccountId,
          installationMlDsa65Pk: installed.installationMlDsa65Pk, installationXWingPk: installed.installationXWingPk };
        const paired = await signMachineInstallationBindingV1({ payload: recipient, recoverySecret, accountMlDsa65Pk, randomBytes });
        if (!paired) throw new Error('Missing installation pairing');
        await installed.install({ binding: paired, token: f.credentials.token, accountMlDsa65PublicKey });
        const sealed = mode === 'e2ee' ? await sealMachineInstallationDataKeyEnvelopeV1({ dataKey: f.dataKey,
          binding: paired, expected: recipient, accountMlDsa65Pk, scope: { purpose: 'session', sessionId }, randomBytes }) : null;
        if (mode === 'e2ee' && !sealed) throw new Error('Missing Session recipient envelope');
        let bornSession: ReturnType<typeof createSessionRecordFixture> | undefined;
        const order: string[] = [];
        const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: f.homeId } } });
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(features), {
          status: 200, headers: { 'content-type': 'application/json' } })));
        vi.spyOn(axios, 'post').mockImplementation(async (url, postedBody) => {
          // HTTP fixture: return the real birth producer's posted fields as the Home row.
          const body = postedBody as Parameters<typeof createSessionRecordFixture>[0] & { sharedMetadata: { ciphertext: string } };
          const path = new URL(String(url)).pathname;
          if (path === '/v1/sessions') {
            order.push('birth');
            expect(body).toMatchObject({ encryptionMode: mode,
              ...(mode === 'e2ee' ? { ownerMetadata: f.birth.ownerMetadata, dataEncryptionKey: f.birth.dataEncryptionKey }
                : { dataEncryptionKey: null }) });
            bornSession = createSessionRecordFixture({ id: sessionId, encryptionMode: mode, metadataLayoutVersion: 1,
              metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata, agentState: body.agentState,
              dataEncryptionKey: body.dataEncryptionKey, share: null });
            return { status: 200, data: { created: true, session: { id: sessionId, encryptionMode: mode } } };
          }
          if (path === `/v1/sessions/${sessionId}/machine-secret-grants`) {
            order.push('readiness');
            return { status: 200, data: { ok: true, grants: [] } };
          }
          if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
          throw new Error(`Unexpected Home mutation: ${path}`);
        });
        vi.spyOn(axios, 'get').mockImplementation(async url => {
          const path = new URL(String(url)).pathname;
          if (path === `/v2/sessions/${sessionId}`) {
            order.push('attach');
            return { status: 200, data: { session: { ...bornSession, dataEncryptionKey: null },
              accessKey: { machineEnvelope: sealed ? encodeBase64(sealed) : null }, restrictedRuntimeAdmission: { v: 1 } } };
          }
          throw new Error(`Unexpected Account read: ${path}`);
        });
        const scope = { accountId: f.accountId, machineId: f.machineId };
        const operations = createHostActionOperationRuntime({ serverId: f.serverId, machineId: f.machineId,
          resolveAccountId: async () => f.accountId, generateOperationId: () => 'workflow-birth-operation' });
        const observations: string[] = [];
        const startup = createTrustedWorkflowSessionStartup(() => ({ serverId: f.serverId, machineId: f.machineId,
          rpcContext: {}, observeExecution: operations.observeExecution,
          readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
          sessionCreationInstallation: f.installation,
          machineActionDirectTargetTransport: { machineId: f.machineId, invoke: async (method, request) => {
            if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT)
              return await prepareSessionCreationTarget({ request: SessionCreationTargetPreparationRequestV1Schema.parse(request) });
            if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: { 'cli.claude': {
              ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
                update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
                platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
            if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
              protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: { claude: { id: 'claude', title: 'Claude',
                capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
            throw new Error(`Unexpected Machine boundary: ${method}`);
          } },
          transport: operation => ({
            // The native runner is the boundary here. Its Session commit/receipt,
            // readiness and attach preparation use the real production owner.
            spawn: async (request, options) => {
              const committed = await commitDaemonLaunchSession({
                api: { getOrCreateSession: async () => { throw new Error('Installed Account creation is forbidden'); } },
                credentials: f.credentials, directory: request.directory, options: { ...request,
                  spawnActionContext: options?.localActionContext, projectSetupOperation: operation },
                onCommitted: () => { order.push('receipt'); },
              });
              if (!committed.ok) return committed.result;
              expect(committed.session.attachPayload.restrictedSessionRuntime).toMatchObject({
                sessionId, accountId: f.accountId, machineBearer: f.credentials.token,
                proof: expect.any(Object), detailProof: expect.any(Object),
              });
              expect(committed.session.options.existingSessionId).toBe(sessionId);
              order.push('launch');
              return { type: 'success', sessionId, sessionCreationOutcome: committed.session.sessionCreationOutcome };
            },
            resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); },
          }),
          observeOperation: (operation, options) => operations.handlers.getV2({ operationId: operation.operationId,
            ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
            ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
          cancelOperation: async operation => operations.runner.cancel(scope, operation.operationId), cleanupOnFailure: async () => {},
        }));
        await expect(runWithServerHttpBaseUrl('http://home.test', () => startup({ creationKey: 'workflow:run:step',
          request: { credentials: f.credentials, directory: process.cwd(),
            machineId: f.machineId, accountEncryptionCurrentness: null,
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
          actionAdmission: f.admitted, onObservation: async operation => { observations.push(operation.state); },
        }))).resolves.toEqual({ sessionId, started: expect.objectContaining({ type: 'success', sessionId, disposition: 'created' }) });
        expect(observations).toContain('running');
        // An encrypted start opens the Session once for its key and once to attach.
        expect(order).toEqual(['birth', 'receipt', 'readiness', 'attach', ...(mode === 'e2ee' ? ['attach'] : []), 'launch']);
      });
    });

    it('O-MACH admitted-slot retry retains wrapped bytes and separates two Session keys', async () => {
      const mode = 'e2ee' as const;
      const runId = 'due-run';
      const contentRoot = new Uint8Array(randomBytes(32));
      const keys: string[] = [];
      const bodies: string[] = [];
      const recoverySecret = new Uint8Array(randomBytes(32));
      onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
      await withRestrictedMachineStartupClient(async installed => {
        for (const invocationId of ['due-slot-a', 'due-slot-b']) {
          const sessionId = `session-${invocationId}`;
          const f = await admittedStartup(mode, sessionId, { runId, invocationId, contentRoot });
          keys.push(f.birth.sessionDataKey);
          const posted: string[] = [];
          const postedWraps: string[] = [];
          const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
          const accountMlDsa65Pk = Buffer.from(accountMlDsa65PublicKey).toString('base64url');
          const recipient = { ...f.scope, accountId: f.custodianAccountId,
            installationMlDsa65Pk: installed.installationMlDsa65Pk, installationXWingPk: installed.installationXWingPk };
          const paired = await signMachineInstallationBindingV1({ payload: recipient, recoverySecret, accountMlDsa65Pk, randomBytes });
          if (!paired) throw new Error('Missing installation pairing');
          await installed.install({ binding: paired, token: f.credentials.token, accountMlDsa65PublicKey });
          const sealed = mode === 'e2ee' ? await sealMachineInstallationDataKeyEnvelopeV1({ dataKey: f.dataKey,
            binding: paired, expected: recipient, accountMlDsa65Pk, scope: { purpose: 'session', sessionId }, randomBytes }) : null;
          if (mode === 'e2ee' && !sealed) throw new Error('Missing Session recipient envelope');
          let bornSession: ReturnType<typeof createSessionRecordFixture> | undefined;
          const order: string[] = [];
          const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: f.homeId } } });
          vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(features), {
            status: 200, headers: { 'content-type': 'application/json' } })));
          vi.spyOn(axios, 'post').mockImplementation(async (url, postedBody) => {
          // HTTP fixture: return the real birth producer's posted fields as the Home row.
          const body = postedBody as Parameters<typeof createSessionRecordFixture>[0] & { sharedMetadata: { ciphertext: string } };
            const path = new URL(String(url)).pathname;
            if (path === '/v1/sessions') {
              order.push('birth');
              expect(body).toMatchObject({ encryptionMode: 'e2ee', ownerMetadata: f.birth.ownerMetadata,
                dataEncryptionKey: f.birth.dataEncryptionKey });
              posted.push(JSON.stringify(body));
              if (typeof body.dataEncryptionKey !== 'string') throw new Error('Missing E2EE birth wrap');
              postedWraps.push(body.dataEncryptionKey);
              // Home committed, but the first acknowledgement was lost. Retry is
              // deliberate and in-frame; no new Action admission or key preparation.
              bornSession = createSessionRecordFixture({ id: sessionId, encryptionMode: mode, metadataLayoutVersion: 1,
                metadata: body.sharedMetadata.ciphertext, ownerMetadata: body.ownerMetadata, agentState: body.agentState,
                dataEncryptionKey: body.dataEncryptionKey, share: null });
              if (posted.length === 1) throw Object.assign(new Error('Lost birth acknowledgement'), { code: 'ECONNRESET' });
              return { status: 200, data: { created: false, session: { id: sessionId, encryptionMode: mode } } };
            }
            if (path === `/v1/sessions/${sessionId}/machine-secret-grants`) {
              order.push('readiness');
              return { status: 200, data: { ok: true, grants: [] } };
            }
            if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
            throw new Error(`Unexpected Home mutation: ${path}`);
          });
          vi.spyOn(axios, 'get').mockImplementation(async url => {
            const path = new URL(String(url)).pathname;
            if (path === `/v2/sessions/${sessionId}`) {
              order.push('attach');
              return { status: 200, data: { session: { ...bornSession, dataEncryptionKey: null },
                accessKey: { machineEnvelope: sealed ? encodeBase64(sealed) : null }, restrictedRuntimeAdmission: { v: 1 } } };
            }
            throw new Error(`Unexpected Account read: ${path}`);
          });
          const scope = { accountId: f.accountId, machineId: f.machineId };
          const operations = createHostActionOperationRuntime({ serverId: f.serverId, machineId: f.machineId,
            resolveAccountId: async () => f.accountId, generateOperationId: () => 'workflow-birth-operation' });
          const observations: string[] = [];
          const startup = createTrustedWorkflowSessionStartup(() => ({ serverId: f.serverId, machineId: f.machineId,
            rpcContext: {}, observeExecution: operations.observeExecution,
            readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }),
            sessionCreationInstallation: f.installation,
            machineActionDirectTargetTransport: { machineId: f.machineId, invoke: async (method, request) => {
              if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT)
                return await prepareSessionCreationTarget({ request: SessionCreationTargetPreparationRequestV1Schema.parse(request) });
              if (method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: { 'cli.claude': {
                ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
                  update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
                  platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
              if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return {
                protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: { claude: { id: 'claude', title: 'Claude',
                  capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
              throw new Error(`Unexpected Machine boundary: ${method}`);
            } },
            transport: operation => ({
              // The native runner is the boundary here. Its Session commit/receipt,
              // readiness and attach preparation use the real production owner.
              spawn: async (request, options) => {
                const launch = () => commitDaemonLaunchSession({
                  api: { getOrCreateSession: async () => { throw new Error('Installed Account creation is forbidden'); } },
                  credentials: f.credentials, directory: request.directory, options: { ...request,
                    spawnActionContext: options?.localActionContext, projectSetupOperation: operation },
                  onCommitted: () => { order.push('receipt'); },
                });
                await expect(launch()).rejects.toMatchObject({ code: 'outcome_unknown' });
                const committed = await launch();
                if (!committed.ok) return committed.result;
                expect(committed.session.attachPayload.restrictedSessionRuntime).toMatchObject({
                  sessionId, accountId: f.accountId, machineBearer: f.credentials.token,
                  proof: expect.any(Object), detailProof: expect.any(Object),
                });
                expect(committed.session.options.existingSessionId).toBe(sessionId);
                order.push('launch');
                return { type: 'success', sessionId, sessionCreationOutcome: committed.session.sessionCreationOutcome };
              },
              resolveSpawnSessionByNonce: async () => { throw new Error('No nonce fallback expected'); },
            }),
            observeOperation: (operation, options) => operations.handlers.getV2({ operationId: operation.operationId,
              ...(options.waitForTerminal ? { waitForTerminal: true } : {}),
              ...(options.includeSetupReview ? { includeSetupReview: true } : {}) }, options.signal ? { signal: options.signal } : undefined),
            cancelOperation: async operation => operations.runner.cancel(scope, operation.operationId), cleanupOnFailure: async () => {},
          }));
          await expect(runWithServerHttpBaseUrl('http://home.test', () => startup({ creationKey: `workflow:${runId}:${invocationId}`,
            request: { credentials: f.credentials, directory: process.cwd(),
              machineId: f.machineId, accountEncryptionCurrentness: null,
              agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            actionAdmission: f.admitted, onObservation: async operation => { observations.push(operation.state); },
          }))).resolves.toEqual({ sessionId, started: expect.objectContaining({ type: 'success', sessionId, disposition: 'rejoined' }) });
          expect(observations).toContain('running');
          expect(order).toEqual(['birth', 'birth', 'receipt', 'readiness', 'attach', 'attach', 'launch']);
          expect(posted).toHaveLength(2);
          expect(posted[1]).toBe(posted[0]);
          expect(postedWraps[1]).toBe(postedWraps[0]);
          bodies.push(posted[0]!);
        }
      });
      expect(keys[0]).not.toBe(keys[1]);
      expect(bodies[0]).not.toBe(bodies[1]);
    });

    it('returns typed no_trusted_machine_online for E2EE without sealed birth', async () => {
      await withRestrictedMachineStartupClient(async () => {
        onTestFinished(() => { vi.restoreAllMocks(); });
        const f = await admittedStartup('plain', 'session');
        const authorization = f.admitted.context.externalActionExecutionAuthorization;
        if (!authorization) throw new Error('Missing producer authorization');
        // Missing trusted E2EE birth: preserve the produced requester admission,
        // but supply no codec or carrier. Installed Account keys cannot repair it.
        const missingBirthAdmission = { ...f.admitted, context: { ...f.admitted.context,
          externalActionExecutionAuthorization: { ...authorization, binding: { ...authorization.binding,
            accountEncryptionMode: 'e2ee' as const } },
        } };
        const operations = createHostActionOperationRuntime({ machineId: f.machineId, resolveAccountId: async () => f.accountId });
        const startup = createTrustedWorkflowSessionStartup(() => ({ serverId: f.serverId, machineId: f.machineId,
          rpcContext: {}, observeExecution: operations.observeExecution,
          transport: () => { throw new Error('Missing birth must not launch'); },
          observeOperation: async () => { throw new Error('Missing birth must not observe'); },
          cancelOperation: async () => {}, cleanupOnFailure: async () => {},
        }));
        await expect(startup({ creationKey: 'workflow:run:step', actionAdmission: missingBirthAdmission,
          request: { credentials: createBaseRuntimeParams().credentials, directory: process.cwd(), machineId: f.machineId },
        })).rejects.toMatchObject({ code: 'no_trusted_machine_online' });
      });
    });

    it.each(['waiting_for_review', 'completed', 'parked', 'interrupted',
      'succeeded', 'paused', 'cancelled', 'skipped'])('accepts normal first-start outcome %s', state => {
      const warn = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
      onTestFinished(() => { warn.mockRestore(); });
      reportRestrictedWorkflowFirstStartResult({ state }, 'run_1');
      expect(warn).not.toHaveBeenCalled();
    });

    it.each(['failed', 'outcome_uncertain'])('reports first-start failure %s', state => {
      const warn = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
      onTestFinished(() => { warn.mockRestore(); });
      reportRestrictedWorkflowFirstStartResult({ state }, 'run_1');
      expect(warn).toHaveBeenCalledWith(expect.any(String), { runId: 'run_1', state });
    });
  });

  it('reads recovered Team source eligibility after the serving daemon restarts', async () => {
    const credentials = { token: 'source-custodian', encryption: null };
    const home = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { id: 'source-custodian' } });
    const connect = vi.spyOn(ApiMachineClient.prototype, 'connect').mockImplementation(() => {});
    onTestFinished(() => { home.mockRestore(); connect.mockRestore(); });
    const account = { service: MUSE_ACCOUNT_SERVICE, accountId: 'saved-muse' };
    const profile = QualifiedConnectedAccountProfileV4Schema.parse({ ref: account, status: 'connected',
      authenticationModeId: 'native-import', revisionSemantics: 'revisioned', configurationReady: false,
      configurationRevision: null, credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', kind: 'oauth', scopes: [] });
    let accounts: readonly (typeof profile)[] = [];
    // Supply the Home metadata at its IO boundary. Keep the purpose predicate,
    // both daemon bootstrap stages, and the serialized Machine RPC real.
    const resolveTarget = createPurposeTargetResolver({ available: true,
      resolveService: async () => ({ service: MUSE_ACCOUNT_SERVICE, authentication: museAccountDescriptor.authentication }),
      listAccounts: async () => accounts });
    const machine = { id: 'source-broker', encryptionMode: 'plain' as const,
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 };
    const readReadinessFromStartedDaemon = async () => {
      const params = { ...createBaseRuntimeParams({ api: await ApiClient.create(credentials), credentials,
        workspaceSyncHandoffAdapter: undefined, getServerFeaturesSnapshot: () => ({ status: 'ready',
          features: FeaturesResponseSchema.parse({ features: { providers: { enabled: true } } }) }) }),
        teamCredentialShareAdmission: plainShareAdmission(),
        observeConnectedAccountTargetAvailability: async (target: Parameters<typeof resolveTarget>[0], signal: AbortSignal) =>
          (await resolveTarget(target, signal, true)) !== null };
      const bootstrap = createDaemonMachineBootstrapRuntime(params);
      const runtime = await bootstrapMachineSyncRuntime({ ...bootstrap, machine, machineId: machine.id,
        preferredHost: 'test-host', happyHomeDir: configuration.happyHomeDir, happyLibDir: configuration.happyHomeDir,
        filesystemAccessPolicy: { kind: 'osUser' }, takeoverRequested: false,
        connectedServiceRefreshLoopHandle: null, connectedServiceQuotasLoopHandle: null });
      try {
        if (!runtime.apiMachine) throw new Error('Missing Machine RPC runtime');
        return DaemonProviderTeamCredentialBrokerEligibilityResponseV1Schema.parse(await runtime.apiMachine.invokeLocalMachineAction(
          RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY, { machineId: machine.id,
            teamId: 'team', resourceId: 'share', expectedResourceRevision: 2, scope: 'source_credential',
            source: { v: 1, kind: 'connected_account', target: { kind: 'account', account }, credentialIncarnation: 'saved-source' } },
        ));
      } finally {
        await retireMachineSyncRuntimeAttempt(runtime);
        await bootstrap.beforeShutdown();
      }
    };
    await expect(readReadinessFromStartedDaemon()).resolves.toEqual({ status: 'unavailable', reason: 'source_unavailable' });
    accounts = [profile];
    await expect(readReadinessFromStartedDaemon()).resolves.toEqual({ status: 'eligible' });
  });

  it('uses current machine CPU capacity for execution-run statistics after bootstrap', async () => {
    const credentials = { token: 'cpu-capacity-account', encryption: null };
    const runId = 'fin-type-1109b-capacity';
    let effectiveCores = 0.5;
    let sample = 0;
    // HTTP and native process census are system boundaries; bootstrap, API,
    // handler registration and CPU sampling remain real.
    const home = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { id: 'cpu-capacity-account' } });
    const census = vi.spyOn(processCensus, 'readProcessCensus').mockImplementation(async () => ({
      status: 'ok', capturedAtMs: ++sample * 1_000, logicalCpus: 8,
      rows: [{ pid: process.pid, ppid: null, start: { startTimeMs: 1 }, principal: null,
        name: 'execution-run', memory: null, cpuTimeUs: sample * 250_000 }],
    }));
    const registrations = vi.spyOn(RpcHandlerManager.prototype, 'registerHandler');
    const params = { ...createBaseRuntimeParams({ api: await ApiClient.create(credentials), credentials,
      workspaceSyncHandoffAdapter: undefined }), readMachineEffectiveCores: () => effectiveCores };
    const bootstrap = createDaemonMachineBootstrapRuntime(params);
    const machine = await bootstrap.createConnectedApiMachine({ id: 'cpu-capacity-machine', encryptionMode: 'plain',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    try {
      if (!machine) throw new Error('Missing actual Machine client');
      machine.setRPCHandlers({ spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
        stopSession: async () => true, requestShutdown() {} });
      const handler = registrations.mock.calls.find(([method]) => method === RPC_METHODS.DAEMON_EXECUTION_RUNS_LIST)?.[1];
      if (!handler) throw new Error('Missing execution-run handler');
      await writeExecutionRunMarker({ pid: process.pid, happySessionId: 'capacity-session', runId, callId: 'capacity-call',
        sidechainId: 'capacity-side', intent: 'review', backendTarget: { kind: 'backend', backendId: 'claude' },
        status: 'running', startedAtMs: 1, updatedAtMs: 1 });
      const readCpu = async () => DaemonExecutionRunListResponseSchema.parse(await handler({})).runs
        .find(run => run.runId === runId)?.process?.cpu;
      expect(await readCpu()).toBeUndefined();
      expect(await readCpu()).toBe(50);
      effectiveCores = 0.25;
      expect(await readCpu()).toBeUndefined();
      expect(await readCpu()).toBe(100);
    } finally {
      await removeExecutionRunMarker(runId);
      await machine?.shutdown();
      await bootstrap.beforeShutdown();
      registrations.mockRestore();
      census.mockRestore();
      home.mockRestore();
    }
  });

  it('retains failed-attachment finite custody before plugin disposal while attempt cleanup is still waiting', async () => {
    const credentials = { token: 'failed-attachment-token', encryption: null };
    const admissionDrain = createDaemonAdmissionDrain();
    const admission = createProjectWorkerAdmission({ machineId: 'attachment-worker', admissionDrain,
      readPolicy: () => getMachineFinitePolicyV1({ read: async () => ({ status: 'ready', metadataVersion: 1,
        metadata: { finitePolicyV1: { accepting: true, runAtMost: 1 } } }),
        compareAndSwap: async () => ({ status: 'unavailable' }) }),
    });
    // Home profile/publication and the process/peer-stop adapters are the only
    // controlled boundaries. Bootstrap, Api, registration, runner and drain stay real.
    vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { id: 'attachment-account' } });
    const bootstrap = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: await ApiClient.create(credentials), credentials, admissionDrain,
      workspaceSyncHandoffAdapter: undefined,
    }));
    const apiMachine = await bootstrap.createConnectedApiMachine({ id: 'attachment-worker',
      encryptionMode: 'plain',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    });
    if (!apiMachine) throw new Error('Missing actual Machine client');
    apiMachine.setRPCHandlers({ spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
      stopSession: async () => true, requestShutdown() {},
    }, { createProjectFiniteRuntime: async ports => ({ ...ports,
      serverId: 'home', machineId: 'attachment-worker', accountId: 'attachment-account', credentials,
      serverHttpBaseUrl: 'https://attachment-home.invalid', workerAdmission: admission,
      nativeIo: { resolveTool: async () => null }, resolveWorkspaceExecutionConfig: async () => null,
      environmentIo: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }),
    }) });
    const events: string[] = [];
    let settleProcess!: () => void;
    const processSettled = new Promise<void>(resolve => { settleProcess = resolve; });
    let releasePeerStop!: () => void;
    const peerStopped = new Promise<void>(resolve => { releasePeerStop = resolve; });
    let attemptCleanup: Promise<void> | undefined;
    let shutdown: Promise<void> | undefined;
    try {
      expect(await apiMachine.observeActionExecution({ actionId: 'projects.compute.exec', input: {},
        actionRequestId: 'failed-attachment-exec', execute: operation => {
          if (!operation.operationAcceptance) throw new Error('Missing actual finite operation');
          return admission.execute({ operationId: operation.operationAcceptance.operationId,
            workspaceRefId: 'attachment-copy', signal: operation.signal,
            accept: handle => {
              operation.operationOwnerUpdate.update({ domainRef: { kind: 'projectCommand', purpose: 'exec',
                serverId: 'home', machineId: 'attachment-worker', workspaceRefId: 'attachment-copy', cwd: '/project' } });
              operation.operationAcceptance?.accept(handle);
            }, run: async reservation => {
              reservation.phase('running');
              operation.operationOwnerUpdate.update({ state: 'running' });
              operation.operationCancellation?.onRequest(() => {
                events.push('stop-unconfirmed');
                operation.operationOwnerUpdate.update({ observation: { kind: 'stop_unconfirmed', code: 'stop_unconfirmed' } });
              });
              await processSettled;
              events.push('process-settled');
              return { kind: 'process_settled', result: { ok: false, errorCode: 'cancelled', error: 'cancelled' } };
            },
          });
        },
      })).toMatchObject({ ok: true, result: { operation: { state: 'accepted' } } });
      await expect.poll(async () => {
        const snapshot = await admission.load();
        return snapshot.kind === 'known' ? snapshot.running : null;
      }).toBe(1);
      // The failed handoff cleared the routing projection. Existing attempt
      // cleanup has not reached Api.shutdown because its peer stop is pending.
      attemptCleanup = retireMachineSyncRuntimeAttempt({ apiMachine, automationWorker: null,
        roleActivations: null, machineConnectionStateCleanup: null,
        disposeInactiveSessionUsageLimitRecovery: null, stopMachineIrohAcceptor: async () => await peerStopped,
        stopPeerMediationLoopbackServer: async () => {},
      });
      const beforeShutdown = createBeforeShutdownDrain({ admissionDrain,
        spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
        shutdownSpawnDrainGraceMs: 0, shutdownSpawnDrainPollMs: 10, getApiMachineForSessions: () => null,
        // Final shutdown consumes the same retained bootstrap owner, not the
        // cleared session-routing projection.
        retireFiniteExecution: bootstrap.retireProjectFiniteExecution,
        buildUnexpectedSpawnResult: errorMessage => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage }),
        disposePluginRuntimeRegistry: async () => { events.push('plugin-disposed'); },
      });
      shutdown = beforeShutdown();
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(events).toEqual(['stop-unconfirmed']);
      expect(await admission.load()).toMatchObject({ running: 1 });
      settleProcess();
      await shutdown;
      expect(events).toEqual(['stop-unconfirmed', 'process-settled', 'plugin-disposed']);
    } finally {
      settleProcess();
      releasePeerStop();
      await Promise.all([attemptCleanup, shutdown]);
      await apiMachine.shutdown();
      vi.restoreAllMocks();
    }
  });
  it('reads the personal SOURCE manifest through portable Home admission and refuses lost binding or cancellation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'finite-source-inspection-'));
    const home = await mkdtemp(join(tmpdir(), 'finite-source-home-'));
    const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
    const serverId = 'source-local-profile';
    const homeId = 'srv_sourceHome';
    const serverHttpBaseUrl = 'https://source-home.invalid';
    const accountId = 'source-account';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
    const source = { id: 'source-ref', serverId: homeId, machineId: 'source-machine', rootPath: root, projectKey: 'project', createdAtMs: 1 };
    let custodian: string | undefined = accountId;
    let malformedReply = false;
    let issued = 0;
    let sourcePublicationReads = 0;
    const sourcePublicationProjections: unknown[] = [];
    let publicationState: 'current' | 'missing' | 'revoked' | 'replaced' = 'current';
    let publicationStatus = 200;
    let accountModeReply: 'plain' | 'invalid' | 'throw' = 'plain';
    const accountModeError = new Error('Fixture Account mode read failed');
    const inspectionInputs: unknown[] = [];
    let currentnessChannel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | undefined;
    try {
      scope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: serverId, HAPPIER_SERVER_URL: serverHttpBaseUrl });
      reloadConfiguration();
      const profile = { id: serverId, name: 'Source', serverUrl: serverHttpBaseUrl, webappUrl: serverHttpBaseUrl,
        createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact' as const,
        homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: homeId,
          canonicalServerUrl: serverHttpBaseUrl, revision: 1, endpoints: [{ kind: 'https', url: serverHttpBaseUrl }] }) };
      await updateSettings(settings => ({ ...settings, activeServerId: serverId, servers: { [serverId]: profile } }));
      await writeStoredCredentialsForServerId(serverId, credentials);
      reloadConfiguration();
      currentnessChannel = await createRequesterCurrentnessSocketHarness();
      const installation = await readOrCreateInstallationIdentity();
      const machinePublication = () => ({ ...ExternalActionMachineBootstrapV1Schema.parse({
        id: source.machineId, kind: 'persistent', active: true, installationId: installation.installationId,
        revokedAt: publicationState === 'revoked' ? 1 : null,
        replacedByMachineId: publicationState === 'replaced' ? 'replacement-machine' : null,
        dataEncryptionKey: null, runnerContentKeyBinding: null,
        ...(custodian === undefined ? {} : { access: {
          custodian: { accountId: custodian, displayName: 'Source owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready',
        } }),
      }), installationPublicKey: Buffer.from(installation.publicKey, 'base64url').toString('base64'), installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(installation) });
      await mkdir(join(root, '.happier'));
      await writeFile(join(root, '.happier/project.json'), JSON.stringify({ version: 1,
        scripts: { check: { source: { kind: 'command', command: 'must-not-run' }, execution: 'portable',
          memoryDemand: { bytes: 123, basis: { kind: 'declared' } } } } }));
      // Home HTTP is the boundary for original-Account admission and delivery.
      // The Machine decoder, Action executor/registrar and manifest reader stay real.
      vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
        expect(url).toMatch(/^https:\/\/source-home\.invalid\//);
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        if (url.endsWith('/v2/account/settings')) {
          return { status: 200, data: { content: { t: 'plain', v: {} }, version: 0 } };
        }
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
        if (url.endsWith('/v1/account/encryption')) {
          if (accountModeReply === 'throw') throw accountModeError;
          return { status: 200, data: accountModeReply === 'invalid' ? {} : { mode: 'plain', updatedAt: 0 } };
        }
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
          mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
        } };
        if (url.endsWith('/v1/machines')) return { status: 200, data: [machinePublication()] };
        if (url.endsWith(`/v1/machines/${source.machineId}`)) {
          sourcePublicationReads++;
          sourcePublicationProjections.push(options?.headers?.Accept);
          if (publicationState === 'missing') return { status: 404, data: { error: 'not_found' } };
          if (publicationStatus !== 200) {
            // Mirror Axios' genuine response-status boundary for each requested projection.
            if (options?.validateStatus && !options.validateStatus(publicationStatus))
              throw createHttpStatusError(publicationStatus, 'Fixture Machine publication refused');
            return { status: publicationStatus, data: { error: 'access_denied' } };
          }
          return { status: 200, data: { machine: {
            ...machinePublication(), storageMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
          } } };
        }
        return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      });
      const sourceRpc = new RpcHandlerManager({ scopePrefix: source.machineId, localMachineId: source.machineId, encryptionMode: 'plain' });
      const projectDefinitionAction = createProjectDefinitionAction({ serverId, machineId: source.machineId, workingDirectory: root,
        accessPolicy: { kind: 'restrictedRoots', roots: [root] } });
      const sourceParams = { token, credentials, sessionId: '', mode: 'plain' as const, ctx: null,
        serverId, serverIdentityId: homeId, serverHttpBaseUrl, projectDefinitionAction,
        externalActionMachineInstallationId: installation.installationId, externalActionMachineRequestPrivateKey: installation.privateKey,
        machineActionDirectTargetTransport: { machineId: source.machineId,
          invoke: (method: string, input: unknown, options: Parameters<RpcHandlerManager['invokeLocal']>[2]) => sourceRpc.invokeLocal(method, input, options) } };
      const sourceExecutor = createActionExecutor(createCliActionDeps(sourceParams));
      registerProjectDefinitionHandlers({ machineId: source.machineId,
        rpcHandlerManager: sourceRpc, actionExecutor: sourceExecutor,
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
        expect(resolveServerHttpBaseUrl()).toBe(serverHttpBaseUrl);
        if (url.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse(request.envelope);
        expect(request.machineId).toBe(source.machineId);
        inspectionInputs.push(envelope.input);
        expect(envelope).toMatchObject({ target: { kind: 'machine', machineId: source.machineId },
          input: { workspace: { serverId: expect.stringMatching(new RegExp(`^(${homeId}|${serverId})$`)),
            workspaceId: source.id, machineId: source.machineId, rootPath: root } } });
        if (url.endsWith(bindExternalActionExecutionAuthorizationHttpPathV1('projects.inspect'))) {
          return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1,
            token: 'source-home-authorization', installationRecipient: installationRecipientAnswerFixture(installation, installation.installationId), binding: { accountId, custodianAccountId: accountId,
              authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
              serverIdentityId: homeId, machineId: source.machineId, installationId: installation.installationId,
              actionId: 'projects.inspect', requestId: envelope.requestId, target: envelope.target,
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            } }) };
        }
        expect(url).toBe(`${serverHttpBaseUrl}/v1/actions/projects.inspect`);
        expect(options?.headers?.[AUTHORITY_CEILING_HEADER_V1]).toBe('account_automation');
        expect(request.executionAuthorization?.binding).toMatchObject({ serverIdentityId: homeId,
          accountId, machineId: source.machineId, installationId: installation.installationId });
        issued++;
        const authorization = request.executionAuthorization;
        if (!authorization || !('authentication' in authorization.binding)) throw new Error('Missing SOURCE Account admission');
        const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: 'projects.inspect', envelope,
          principal: { accountId, authority: resolveExternalActionRootInvocationAuthority(authorization), authentication: authorization.binding.authentication },
          currentMachineId: source.machineId, currentServerId: serverId, currentServerHttpBaseUrl: serverHttpBaseUrl,
          currentInstallationId: installation.installationId, externalActionMachineRequestPrivateKey: installation.privateKey,
          executionAuthorization: authorization, resolveTarget: createDaemonExternalActionTargetResolver({ credentials }), executor: sourceExecutor,
          verifyExecutionAuthorization: input => verifyExternalActionExecutionAuthorizationCurrent({ ...input,
            privateKey: installation.privateKey, installationId: installation.installationId, serverHttpBaseUrl }),
          prepareRequesterAccountContext: input => prepareInstalledRequesterAccountActionContext({ ...input,
            purpose: input.purpose ?? { kind: 'external_action' }, machineId: source.machineId, serverId, serverHttpBaseUrl,
            ownCredentials: credentials,
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: source.machineId }),
            createExecutor: context => createActionExecutor(createCliActionDeps({ ...sourceParams,
              token: context.credentials.token, credentials: context.credentials })) }),
        });
        if (result.kind !== 'response') throw new Error(`SOURCE inspection ingress refused: ${result.errorCode}`);
        if (result.response.v !== 1) throw new Error(`Unexpected SOURCE response version: ${result.response.v}`);
        return { status: 200, data: malformedReply ? ExternalActionResponseEnvelopeV1Schema.parse({ ...result.response,
          execution: { ok: true, result: { definition: result.response.execution, detection: {}, extraAuthority: true } } }) : result.response };
      });
      vi.spyOn(machineTransport, 'callExactMachineRpc').mockRejectedValue(new Error('Source inspection must use Home admission'));
      vi.spyOn(machineTransport, 'callMachineRpc').mockRejectedValue(new Error('Source inspection must not retarget'));
      const inspect = createProjectFiniteSourceManifestInspector({ credentials, serverId, serverHttpBaseUrl, accountId,
        ingress: { signal: new AbortController().signal } });
      const signal = new AbortController().signal;
      const inspected = await inspect({ source, signal, command: { usage: 'script', name: 'check' } });
      expect(inspectionInputs[0]).toMatchObject({ read: { kind: 'execution', command: { usage: 'script', name: 'check' } } });
      expect(inspected).toMatchObject({ document: { status: 'valid', manifest: {
        scripts: { check: { execution: 'portable', memoryDemand: { bytes: 123 } } },
      } } });
      expect(inspected.document).not.toHaveProperty('bytes');
      expect(inspected.document).not.toHaveProperty('original');
      expect(issued).toBe(1);
      // The original-Account dispatcher reads one publication for admission;
      // Inspect must not surround that decision with extra custody reads.
      expect(sourcePublicationReads - issued).toBe(0);
      expect(sourcePublicationProjections).not.toContain('application/json;happier-machine-projection=host-facts');
      expect(await inspect({ source: { ...source, serverId }, signal })).toMatchObject({ document: { status: 'valid' } });
      expect(issued).toBe(2);
      expect(sourcePublicationReads - issued).toBe(0);
      for (const scenario of ['ambiguous', 'retired'] as const) {
        await updateSettings(settings => {
          const servers: Record<string, typeof profile> = scenario === 'ambiguous'
            ? { [serverId]: profile, duplicate: { ...profile, id: 'duplicate' } } : {};
          return { ...settings, servers };
        });
        await expect(inspect({ source, signal })).rejects.toMatchObject({ code: 'target_mismatch' });
      }
      await updateSettings(settings => ({ ...settings, servers: { [serverId]: profile } }));
      for (const [unproved, errorCode] of [
        // The Computer list names another person than the Home's admission does.
        ['foreign-account', 'admission_unavailable'],
        [undefined, 'access_denied'],
      ] as const) {
        custodian = unproved;
        const readsBeforeRefusal = sourcePublicationReads;
        await expect(inspect({ source, signal })).rejects.toMatchObject({ code: errorCode });
        expect(sourcePublicationReads - readsBeforeRefusal).toBe(1);
        expect(issued).toBe(2);
      }
      custodian = accountId;
      for (const [unavailable, code] of [
        ['missing', 'access_denied'],
        ['revoked', 'machine_unavailable'],
        ['replaced', 'machine_unavailable'],
      ] as const) {
        publicationState = unavailable;
        const readsBeforeRefusal = sourcePublicationReads;
        await expect(inspect({ source, signal }), unavailable).rejects.toMatchObject({ code });
        expect(sourcePublicationReads - readsBeforeRefusal).toBe(1);
        expect(issued).toBe(2);
      }
      publicationState = 'current';
      const dispatchAtHome = () => dispatchOriginalAccountAction({ actionId: 'projects.inspect',
        input: { workspace: { serverId: source.serverId, workspaceId: source.id, machineId: source.machineId, rootPath: source.rootPath },
          read: { kind: 'execution', command: { usage: 'script', name: 'check' } } },
        requestId: 'source-publication-refusal', target: { kind: 'machine', machineId: source.machineId }, credentials,
        serverHttpBaseUrl, serverIdentityId: homeId, authority: 'account_automation', signal,
      });
      publicationStatus = 403;
      await expect(dispatchAtHome()).rejects.toMatchObject({ code: 'machine_inventory_unavailable', cause: { response: { status: 403 } } });
      accountModeReply = 'invalid';
      await expect(dispatchAtHome()).resolves.toMatchObject({ ok: false, errorCode: 'content_unavailable' });
      accountModeReply = 'throw';
      await expect(dispatchAtHome()).rejects.toBe(accountModeError);
      expect(issued).toBe(2);
      accountModeReply = 'plain';
      publicationStatus = 200;
      await expect(inspect({ source: { ...source, serverId: 'wrong-home' }, signal })).rejects.toMatchObject({ code: 'target_mismatch' });
      const cancellation = new AbortController(); cancellation.abort();
      await expect(inspect({ source, signal: cancellation.signal })).rejects.toMatchObject({ code: 'cancelled' });
      expect(issued).toBe(2);
      malformedReply = true;
      await expect(inspect({ source, signal })).rejects.toMatchObject({ code: 'invalid_action_output' });
      malformedReply = false;
    } finally {
      await currentnessChannel?.close();
      vi.restoreAllMocks();
      scope.restore(); reloadConfiguration();
      await rm(root, { recursive: true, force: true });
      await rm(home, { recursive: true, force: true });
    }
  });

  it('publishes summary changes once and republishes on reconnect and API replacement', async () => {
    let scanListeners: readonly LocalServiceListenerFact[] = [];
    const listenerPid = process.pid + 1;
    const scan = vi.fn(async () => ({ listeners: scanListeners, processes: new Map([
      [listenerPid, { pid: listenerPid, ppid: 1, command: 'node ./node_modules/vite/bin/vite.js', cwd: '/repo' }],
    ]), workspaces: [], diagnostics: [] }));
    const services = createLocalServicesDaemonRuntime({ machineId: 'machine-a', inventoryEnabled: () => true, scan, startLoop: false });
    const publications: unknown[] = [];
    const listeners = new Set<(state: ManagedConnectionState) => void>();
    let delayPublication = false;
    const pendingPublications: Array<() => void> = [];
    const stateFor = (phase: ManagedConnectionState['phase']): ManagedConnectionState => ({ phase, reason: null, attempt: 0, nextRetryAt: null, lastConnectedAt: null, lastDisconnectedAt: null, lastErrorMessage: null });
    const apiMachine = () => {
      let state: DaemonState | null = null;
      return {
        onConnectionStateChange(listener: (state: ManagedConnectionState) => void) {
          listeners.add(listener);
          listener(stateFor('idle'));
          return () => { listeners.delete(listener); };
        },
        async updateDaemonState(handler: Parameters<ApiMachineClient['updateDaemonState']>[0]) {
          if (delayPublication) {
            await new Promise<void>((resolve) => pendingPublications.push(() => {
              state = handler(state);
              publications.push(state.localServices);
              resolve();
            }));
            return 'published' as const;
          }
          state = handler(state);
          publications.push(state.localServices);
          return 'published' as const;
        },
      };
    };
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      // API socket publication is the genuine external boundary; inventory and projection are real.
      api: { machineSyncClient: vi.fn(apiMachine) } as never,
      localServiceSummary: services,
    }));
    const connection = (phase: ManagedConnectionState['phase']) => { for (const listener of listeners) listener(stateFor(phase)); };
    await runtime.createConnectedApiMachine({ id: 'machine-a' } as never);
    expect(publications).toEqual([]);
    connection('online');
    await vi.waitFor(() => expect(publications.at(-1)).toEqual({ v: 1, state: 'ready', runningCount: 0 }));
    delayPublication = true;
    scanListeners = [{ address: '127.0.0.1', port: 5173, protocol: 'tcp', pid: listenerPid }];
    await services.refreshInventoryNow();
    expect(services.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 1 });
    scanListeners = [];
    await services.refreshInventoryNow();
    expect(services.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 0 });
    expect(pendingPublications).toHaveLength(2);
    // A transport/CAS attempt may execute after a newer scan. Even the older handler
    // must read the current owner rather than reverting the machine to its captured count.
    pendingPublications.shift()?.();
    expect(publications.at(-1)).toEqual({ v: 1, state: 'ready', runningCount: 0 });
    pendingPublications.shift()?.();
    delayPublication = false;
    const published = publications.length;
    await services.refreshInventoryNow();
    expect(publications).toHaveLength(published);
    connection('offline');
    connection('online');
    await vi.waitFor(() => expect(publications).toHaveLength(published + 1));
    await runtime.createConnectedApiMachine({ id: 'machine-a' } as never);
    connection('online');
    await vi.waitFor(() => expect(publications).toHaveLength(published + 2));
    expect(listeners.size).toBe(1);
    await runtime.beforeShutdown?.();
    expect(listeners.size).toBe(0);
    await services.stop();
  });
  it('carries Home readiness to the Runner before launch and asks Home once per admission', async () => {
    const request = {
      v: 1 as const,
      kind: 'provider_broker_readiness' as const,
      homeServerIdentityId: 'srv_home',
      activationId: '00000000-0000-4000-8000-000000000010',
      launchManifestCommitment: 'A'.repeat(43),
      resourceId: 'resource-1',
      agentTargetKey: 'agent:happier.agent.codex/codex',
      protocol: 'openai-responses' as const,
      modelId: 'gpt-5',
      initiator: { installationId: 'installation-1', endpointId: 'a'.repeat(64) },
      target: { machineId: 'broker-machine', endpointId: 'b'.repeat(64) },
      installationSignature: 'A'.repeat(4_412),
    };
    const authorization = {
      v: 1 as const,
      binding: {
        homeServerIdentityId: request.homeServerIdentityId,
        activationId: request.activationId,
        launchManifestCommitment: request.launchManifestCommitment,
        resourceId: request.resourceId,
        agentTargetKey: request.agentTargetKey,
        protocol: request.protocol,
        modelId: request.modelId,
        initiator: request.initiator,
        target: request.target,
      },
      credentialSelectionBinding: {
        v: 1 as const,
        resourceId: request.resourceId,
        brokerMachineId: request.target.machineId,
        revision: 7,
        application: {
          agentTargetKey: request.agentTargetKey,
          implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
          endpointTemplateId: 'responses',
          protocol: request.protocol,
        },
        sourceRevision: 'source-revision-7',
      },
      readiness: { kind: 'available' as const },
    };
    const readiness = { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' } as const;
    const authorizeRunnerBrokerReadiness = vi.fn<import('../peer/mediation/loopback/runnerBrokerReadinessApplication').RunnerBrokerReadinessAuthorizer>(async () => authorization);
    const checkRunnerCredentialSelectionCurrentness = vi.fn(async () => ({ kind: 'available' as const }));
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: {
        machineSyncClient: vi.fn(() => ({ setProviderBrokerIngressLive: vi.fn() })),
        authorizeRunnerBrokerReadiness,
      } as never,
      startProviderBrokerApplication: async () => ({
        accountConnectionIngress: false,
        resolveProviderBrokerApplicationTarget: () => null,
        resolveExternalProviderBrokerApplicationTarget: async () => null,
        checkRunnerCredentialSelectionCurrentness,
        close: async () => undefined,
      }),
    }));
    const app = createPeerMediationLoopbackApp({
      nowMs: () => 1,
      expected: { accountId: 'account-b', machineId: request.target.machineId, flowKind: 'bounded_transfer',
        routeKind: 'loopback_direct', endpointFingerprint: 'unused' },
      trustRoots: [],
      irohMachineAdmission: {
        localEndpointId: request.target.endpointId, role: 'acceptor', allowedFlows: [],
        resolveApplicationTarget: () => null,
        resolveRunnerBrokerReadinessApplicationTarget: runtime.peerMediationMachineRpc?.resolveRunnerBrokerReadinessApplicationTarget,
      },
    });
    try {
      await runtime.createConnectedApiMachine({ id: request.target.machineId } as never);
      const signal = new AbortController().signal;
      async function checkReadiness() {
        let localCapability: string | undefined;
        return await checkRunnerBrokerNonInferenceReadiness({
          createRequest: () => request,
          target: { endpointId: request.target.endpointId },
          happyHomeDir: '/unused',
          signal,
          createRuntime: async () => ({
            available: true,
            endpoint: { endpointId: request.initiator.endpointId },
            // Stand in for the native carrier at its two loopback boundaries.
            async openHttpTunnel(offer) {
              const admitted = await app.inject({
                method: 'POST', url: IROH_MACHINE_ADMISSION_PATH, payload: offer.handshake,
                headers: { [IROH_MACHINE_REMOTE_ENDPOINT_HEADER]: request.initiator.endpointId },
              });
              if (admitted.statusCode !== 204) throw new Error(`Machine admission returned ${admitted.statusCode}`);
              const capability = admitted.headers[IROH_MACHINE_APPLICATION_CAPABILITY_HEADER.toLowerCase()];
              const port = Number(admitted.headers[IROH_MACHINE_APPLICATION_PORT_HEADER.toLowerCase()]);
              if (typeof capability !== 'string' || !Number.isInteger(port) || port <= 0) {
                throw new Error('Machine admission omitted the local target');
              }
              localCapability = capability;
              return {
                localPort: port,
                localCapability: capability,
                remoteEndpointId: request.target.endpointId,
                observedPath: 'direct',
                close: async () => undefined,
              };
            },
            shutdown: async () => undefined,
          }),
          fetchImpl: async (url, init) => new Promise<Response>((resolve, reject) => {
            const target = new URL(String(url));
            const client = requestHttp({
              host: target.hostname, port: target.port, path: target.pathname, method: 'POST',
              headers: { 'content-type': 'application/json', connection: 'close' },
              createConnection: () => {
                const socket = connect({ host: target.hostname, port: Number(target.port) });
                socket.write(localCapability!);
                return socket;
              },
            }, (response) => {
              const chunks: Buffer[] = [];
              response.on('data', (data) => chunks.push(data));
              response.on('end', () => resolve(new Response(Buffer.concat(chunks).toString(), { status: response.statusCode })));
              response.on('error', reject);
            });
            client.on('error', reject);
            client.end(String(init?.body));
          }),
        });
      }
      authorizeRunnerBrokerReadiness.mockResolvedValueOnce({ ...authorization, readiness });
      await expect(checkReadiness()).resolves.toEqual(readiness);
      expect(authorizeRunnerBrokerReadiness).toHaveBeenCalledTimes(1);
      expect(checkRunnerCredentialSelectionCurrentness).not.toHaveBeenCalled();

      authorizeRunnerBrokerReadiness.mockClear();
      await expect(checkReadiness()).resolves.toEqual({ kind: 'available' });
      expect(authorizeRunnerBrokerReadiness).toHaveBeenCalledTimes(1);
      expect(checkRunnerCredentialSelectionCurrentness).toHaveBeenCalledTimes(1);

      authorizeRunnerBrokerReadiness.mockResolvedValueOnce({
        ...authorization,
        binding: { ...authorization.binding, activationId: '00000000-0000-4000-8000-000000000011' },
      });
      await expect(checkReadiness()).rejects.toThrow('Machine admission returned 403');
      authorizeRunnerBrokerReadiness.mockRejectedValueOnce(new Error('Home unavailable'));
      await expect(checkReadiness()).rejects.toThrow('Machine admission returned 403');
    } finally {
      await app.close();
      await runtime.beforeShutdown();
    }
  });

  it('installs the broker application for the registered machine, advertises it only while live, and shuts it down', async () => {
    const resolveProviderBrokerApplicationTarget = vi.fn(async () => ({ port: 47_001, localCapability: 'local-capability' }));
    const resolveExternalProviderBrokerApplicationTarget = vi.fn(async () => ({ port: 47_002, localCapability: 'external-capability' }));
    const checkRunnerCredentialSelectionCurrentness = vi.fn(async () => ({ kind: 'available' as const }));
    const close = vi.fn(async () => undefined);
    const setProviderBrokerIngressLive = vi.fn(async () => undefined);
    const startProviderBrokerApplication = vi.fn(async () => ({
      accountConnectionIngress: false,
      resolveProviderBrokerApplicationTarget,
      resolveExternalProviderBrokerApplicationTarget,
      checkRunnerCredentialSelectionCurrentness,
      close,
    }));
    const withOwner = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: {
        machineSyncClient: vi.fn(() => ({ setProviderBrokerIngressLive })),
      } as never,
      startProviderBrokerApplication,
    }));
    const input = {
      handshake: { v: 1, kind: 'provider_broker' },
      authority: {},
      authenticatedRemoteEndpointId: 'a'.repeat(64),
      localEndpointId: 'b'.repeat(64),
      signal: new AbortController().signal,
    } as never;
    await expect(withOwner.peerMediationMachineRpc?.resolveProviderBrokerApplicationTarget?.(input))
      .resolves.toBeNull();
    await withOwner.createConnectedApiMachine({ id: 'registered-machine' } as never);
    expect(startProviderBrokerApplication).toHaveBeenCalledWith({
      machineId: 'registered-machine',
      apiMachine: expect.anything(),
    });
    expect(setProviderBrokerIngressLive).toHaveBeenCalledWith(true, false, false, false);
    await expect(withOwner.peerMediationMachineRpc?.resolveProviderBrokerApplicationTarget?.(input))
      .resolves.toEqual({ port: 47_001, localCapability: 'local-capability' });
    expect(resolveProviderBrokerApplicationTarget).toHaveBeenCalledWith(input);
    const externalInput = { binding: { v: 1, requestId: 'request-1' } } as never;
    await expect(withOwner.peerMediationMachineRpc?.resolveExternalProviderBrokerApplicationTarget?.(externalInput))
      .resolves.toEqual({ port: 47_002, localCapability: 'external-capability' });
    expect(resolveExternalProviderBrokerApplicationTarget).toHaveBeenCalledWith(externalInput);
    await withOwner.beforeShutdown();
    expect(setProviderBrokerIngressLive).toHaveBeenLastCalledWith(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect(setProviderBrokerIngressLive.mock.invocationCallOrder.at(-1))
      .toBeLessThan(close.mock.invocationCallOrder[0]!);

    const withoutOwner = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams());
    expect(withoutOwner.peerMediationMachineRpc?.resolveProviderBrokerApplicationTarget).toBeUndefined();
  });

  it('does not start the daemon inference worker while its canonical feature decision is disabled', async () => {
    const previous = process.env.HAPPIER_FEATURE_VOICE_DAEMON_INFERENCE__ENABLED;
    process.env.HAPPIER_FEATURE_VOICE_DAEMON_INFERENCE__ENABLED = 'false';
    try {
      const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams());
      await expect(runtime.startVoiceInferenceWorkerForMachine('machine_1', 'account_1'))
        .resolves.toBeNull();
    } finally {
      if (previous === undefined) delete process.env.HAPPIER_FEATURE_VOICE_DAEMON_INFERENCE__ENABLED;
      else process.env.HAPPIER_FEATURE_VOICE_DAEMON_INFERENCE__ENABLED = previous;
    }
  });

  it.each([
    { override: undefined, forwardWorker: true, readCatalog: true },
    { override: undefined, forwardWorker: true, readCatalog: false },
    { override: 'false', forwardWorker: true, readCatalog: false },
    { override: undefined, forwardWorker: false, readCatalog: false },
  ])('defers pack recovery with local override $override, forwarding $forwardWorker and catalog read $readCatalog', async ({ override, forwardWorker, readCatalog }) => {
    const home = await mkdtemp(join(tmpdir(), 'daemon-inference-default-'));
    const envScope = createEnvKeyScope([
      'HAPPIER_HOME_DIR', 'HAPPIER_FEATURE_POLICY_ENV', 'HAPPIER_BUILD_FEATURES_ALLOW',
      'HAPPIER_BUILD_FEATURES_DENY', 'HAPPIER_FEATURE_VOICE__ENABLED',
      'HAPPIER_FEATURE_VOICE_AGENT__ENABLED', 'HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED',
      'HAPPIER_FEATURE_VOICE_DAEMON_INFERENCE__ENABLED',
    ]);
    envScope.patch({
      HAPPIER_HOME_DIR: home, HAPPIER_FEATURE_POLICY_ENV: '',
      HAPPIER_BUILD_FEATURES_ALLOW: undefined, HAPPIER_BUILD_FEATURES_DENY: undefined,
      HAPPIER_FEATURE_VOICE__ENABLED: undefined, HAPPIER_FEATURE_VOICE_AGENT__ENABLED: undefined,
      HAPPIER_FEATURE_EXECUTION_RUNS__ENABLED: undefined,
      HAPPIER_FEATURE_VOICE_DAEMON_INFERENCE__ENABLED: override,
    });
    reloadConfiguration();
    const packsRoot = readVoiceInferencePaths().packsRootDir;
    const interruptedBackup = join(packsRoot, '.previous-pack.backup');
    await mkdir(interruptedBackup, { recursive: true });
    await mkdir(join(packsRoot, 'previous-pack'));
    const credentials = { token: 'inference-default-token', encryption: null };
    // Only Home HTTP is controlled; bootstrap, worker, RPC registration and schemas stay real.
    const homeRead = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { id: 'inference-account' } });
    const features = FeaturesResponseSchema.parse({ features: { voice: { enabled: true } } });
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: await ApiClient.create(credentials), credentials,
      getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
      workspaceSyncHandoffAdapter: undefined,
    }));
    let apiMachine: ApiMachineClient | null = null;
    let worker: Awaited<ReturnType<typeof runtime.startVoiceInferenceWorkerForMachine>> = null;
    let roleActivations: ReturnType<typeof createMachineRoleActivationRuntime> | null = null;
    try {
      worker = await runtime.startVoiceInferenceWorkerForMachine('inference-machine', 'inference-account');
      apiMachine = await runtime.createConnectedApiMachine({
        id: 'inference-machine',
        encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
      });
      if (!apiMachine) throw new Error('Missing Machine client');
      apiMachine.setRPCHandlers({
        spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
        stopSession: async () => true, requestShutdown() {},
      }, { getServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
      // The voice role registers its own RPC family when it is activated with the started worker.
      if (worker && forwardWorker) {
        const startedWorker = worker;
        roleActivations = createMachineRoleActivationRuntime({
          rpcHandlerManager: apiMachine.getMachineRoleRpcHandlerManager(),
          roles: { activeRoles: () => new Set(['voice']), subscribe: () => () => {} },
          contexts: { voice: { machineId: 'inference-machine', accountId: 'inference-account',
            startVoiceInferenceWorkerForMachine: async () => startedWorker } },
        });
        await roleActivations.start();
      }
      expect(worker === null).toBe(override === 'false');
      expect(worker?.readProcessRoots() ?? []).toEqual([]);
      expect((await stat(interruptedBackup)).isDirectory()).toBe(true);
      if (readCatalog) {
        const response = DaemonVoiceInferenceStatusResponseSchema.parse(
          await apiMachine.invokeLocalMachineAction(RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS, {}),
        );
        expect(response).toMatchObject({ ok: true });
        if (!response.ok) throw new Error(response.errorCode);
        expect(response.models.every(model => model.installState === 'not_installed')).toBe(true);
        expect(worker?.readProcessRoots()).toEqual([]);
      } else if (!worker || !forwardWorker) {
        await expect(apiMachine.invokeLocalMachineAction(RPC_METHODS.DAEMON_VOICE_INFERENCE_STATUS, {}))
          .resolves.toMatchObject({ errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
      }
      await roleActivations?.stop();
      expect((await stat(interruptedBackup)).isDirectory()).toBe(true);
    } finally {
      await apiMachine?.shutdown();
      if (roleActivations) await roleActivations.stop();
      else await worker?.stop();
      await runtime.beforeShutdown();
      homeRead.mockRestore();
      envScope.restore();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('keeps daemon quiescence out of ownership metadata and reuses the daemon feature observation for Machine capability publication', async () => {
    const machineSyncClient = vi.fn((
      _machine: unknown,
      _metadata: unknown,
      _lifecycleDependencies: Readonly<{
        resolveServerFeaturesSnapshot?: () => Promise<unknown>;
      }>,
    ) => ({}));
    const isShuttingDown = vi.fn(() => false);
    const workspaceSyncHandoffAdapter = {
      prepare: vi.fn(),
      prepareBetween: vi.fn(),
      finalize: vi.fn(),
      commit: vi.fn(),
      abort: vi.fn(),
    };
    const workspaceSync = {
      controller: {},
      readFileAtTarget: vi.fn(),
    } as never;
    const serverFeaturesSnapshot = { status: 'ready', features: { capabilities: {} } } as const;
    const fetchSnapshot = vi.fn(async () => serverFeaturesSnapshot as never)
      .mockResolvedValueOnce({ status: 'error', reason: 'network' } as never);
    const featureStore = createServerFeaturesSnapshotStore({ fetchSnapshot });
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      // Test fixture boundary: only machineSyncClient call arguments are observed.
      api: { machineSyncClient } as never,
      isShuttingDown,
      workspaceSyncHandoffAdapter,
      workspaceSync,
      getServerFeaturesSnapshot: featureStore.getSnapshot,
      refreshServerFeaturesSnapshot: featureStore.refresh,
    }));
    expect(runtime.deviceLocalSecretStorage).toBe(
      deviceLocalSecretStorage,
    );
    const machine = {
      id: 'machine_1',
      encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy' as const,
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
    };

    await runtime.createConnectedApiMachine(machine);

    expect(machineSyncClient).toHaveBeenCalledWith(
      machine,
      expect.not.objectContaining({ isDaemonQuiescing: expect.any(Function) }),
      expect.objectContaining({
        controlPort: 41233,
        isDaemonQuiescing: isShuttingDown,
        workspaceSyncHandoffAdapter,
        workspaceSync,
        resolveServerFeaturesSnapshot: expect.any(Function),
      }),
    );
    const lifecycleDependencies = machineSyncClient.mock.calls[0]?.[2];
    await expect(lifecycleDependencies?.resolveServerFeaturesSnapshot?.()).resolves.toEqual({ status: 'error', reason: 'network' });
    await expect(lifecycleDependencies?.resolveServerFeaturesSnapshot?.()).resolves.toBe(serverFeaturesSnapshot);
    await expect(lifecycleDependencies?.resolveServerFeaturesSnapshot?.()).resolves.toBe(serverFeaturesSnapshot);
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
  });

  it('hands the peer service-export tunnel owner to the daemon so requester revocation can close its tunnels', () => {
    const onServiceExportTunnelsReady = vi.fn();
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({ onServiceExportTunnelsReady }));
    expect(runtime.onServiceExportTunnelsReady).toBe(onServiceExportTunnelsReady);
  });

  it('constructs workspace sync from the registered machine identity before publishing the machine client', async () => {
    const updateDaemonState = vi.fn(async (_updater: (state: DaemonState | null) => DaemonState) => {});
    const machineSyncClient = vi.fn(() => ({ updateDaemonState }));
    const handoffAdapter = {
      prepare: vi.fn(),
      prepareBetween: vi.fn(),
      finalize: vi.fn(),
      commit: vi.fn(),
      abort: vi.fn(),
    };
    const workspaceSync = {
      controller: {},
      readFileAtTarget: vi.fn(),
    } as never;
    const createWorkspaceSyncRuntime = vi.fn(async ({ machineId, onReadinessPublished, onStatusPublished }: Readonly<{
      machineId: string;
      onReadinessPublished(readiness: WorkspaceSyncRuntimeReadinessV1): void;
      onStatusPublished(status: WorkspaceSyncStatusV1): void;
    }>) => {
      onReadinessPublished({
        engine: { state: 'ready' },
        carrier: { state: 'unavailable', errorCode: 'machine_carrier_unavailable' },
      });
      onStatusPublished({
        relationshipId: 'relationship_1',
        controllerMachineId: machineId,
        state: 'watching',
        alphaPath: '/alpha',
        betaPath: '/beta',
        mode: 'keep_synced',
        endpointStates: {
          alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
          beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
        },
        conflictCount: 0,
        lastCycleObservedAtMs: null,
      });
      return {
        handoffAdapter,
        workspaceSync,
      };
    });
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: { machineSyncClient } as never,
      workspaceSyncHandoffAdapter: undefined,
      workspaceSync: undefined,
      createWorkspaceSyncRuntime,
    }));
    const machine = {
      id: 'registered-machine',
      encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy' as const,
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
    };

    await runtime.createConnectedApiMachine(machine);

    expect(createWorkspaceSyncRuntime).toHaveBeenCalledWith({
      machineId: 'registered-machine',
      onReadinessPublished: expect.any(Function),
      onStatusPublished: expect.any(Function),
    });
    expect(machineSyncClient).toHaveBeenCalledWith(
      machine,
      expect.any(Object),
      expect.objectContaining({
        workspaceSyncHandoffAdapter: handoffAdapter,
        workspaceSync,
      }),
    );
    await vi.waitFor(() => expect(updateDaemonState).toHaveBeenCalledOnce());
    const update = updateDaemonState.mock.calls[0]?.[0];
    // Inspect the entire decrypted shared blob, rather than a redacted UI view.
    const published = decryptLegacy(encryptLegacy(update?.(null), machine.encryptionKey), machine.encryptionKey);
    expect(published).toEqual({
      status: 'running',
      workspaceSync: {
        v: 1,
        readiness: {
          engine: { state: 'ready' },
          carrier: { state: 'unavailable', errorCode: 'machine_carrier_unavailable' },
        },
      },
    });
  });

  it('publishes running state with current workspace readiness once on each Home connection', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-workspace-readiness-'));
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
      'HAPPIER_PUBLIC_SERVER_URL', 'HAPPY_ENABLE_V2_CHANGES']);
    let io: SocketServer | undefined;
    let client: ApiMachineClient | null = null;
    let roleActivation: Awaited<ReturnType<typeof activateSessionsRoleForMachineClient>> | undefined;
    let probesWhileDown = 0;
    const servingHome = () => createServer((request, response) => {
      if (!io) {
        probesWhileDown += 1;
        response.writeHead(503).end();
        return;
      }
      response.setHeader('content-type', 'application/json');
      response.end(request.url === '/v1/features'
        ? JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_workspace_test' } } })
        : '{}');
    });
    let http = servingHome();
    const writes: DaemonState[][] = [];
    let stateVersion = 0;
    const serveSocket = () => {
      const server = new SocketServer(http, { path: '/v1/updates' });
      server.on('connection', socket => {
        const connectionWrites: DaemonState[] = [];
        writes.push(connectionWrites);
        socket.on(SOCKET_RPC_EVENTS.REGISTER, (registration: { method: string; batch?: { remainingMethods: string[] } }) => {
          if (registration.batch) {
            socket.emit(SOCKET_RPC_EVENTS.REGISTERED_BATCH, {
              v: 1, registered: [registration.method, ...registration.batch.remainingMethods], rejected: [],
            });
          } else {
            socket.emit(SOCKET_RPC_EVENTS.REGISTERED, { method: registration.method });
          }
        });
        socket.on('machine-update-state', (request: { daemonState: string; expectedVersion: number }, acknowledge) => {
          expect(request.expectedVersion).toBe(stateVersion);
          connectionWrites.push(decodePlainMachineStoredContent(request.daemonState) as DaemonState);
          acknowledge({ result: 'success', version: ++stateVersion });
        });
        socket.on('machine-update-operation-protocol-capabilities', (_request, acknowledge) => {
          acknowledge({ v: 1, result: 'success', revision: 1 });
        });
      });
      return server;
    };
    try {
      await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
      const address = http.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP Home address');
      const serverUrl = `http://127.0.0.1:${address.port}`;
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: serverUrl, HAPPIER_LOCAL_SERVER_URL: serverUrl,
        HAPPIER_PUBLIC_SERVER_URL: serverUrl, HAPPY_ENABLE_V2_CHANGES: 'false' });
      reloadConfiguration();
      const machine = { id: 'workspace-machine', encryptionMode: 'plain' as const, metadata: null, metadataVersion: 0,
        daemonState: null, daemonStateVersion: 0 };
      const controlReady = vi.fn<(ready: boolean) => void>();
      let publishReadiness: ((value: WorkspaceSyncRuntimeReadinessV1) => void) | undefined;
      const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
        api: { machineSyncClient: (machine: ConstructorParameters<typeof ApiMachineClient>[1], ownership: ConstructorParameters<typeof ApiMachineClient>[2], lifecycle: ConstructorParameters<typeof ApiMachineClient>[3]) =>
          new ApiMachineClient('fixture-token', machine, ownership, lifecycle) } as never,
        onMachineControlReadinessChange: controlReady,
        createWorkspaceSyncRuntime: async ({ onReadinessPublished }) => {
          publishReadiness = onReadinessPublished;
          onReadinessPublished({ engine: { state: 'starting' },
            carrier: { state: 'unavailable', errorCode: 'machine_carrier_unavailable' } });
          return { handoffAdapter: createBaseRuntimeParams().workspaceSyncHandoffAdapter, workspaceSync: {} as never };
        },
      }));
      client = await runtime.createConnectedApiMachine(machine);
      if (!client) throw new Error('Expected the Home to create a Machine client');
      roleActivation = await activateSessionsRoleForMachineClient(client, client.setRPCHandlers({
        spawnSession: async () => ({ type: 'success', sessionId: 'unused' }),
        sessionSpawnV1OutcomeRequired: true,
        resolveSpawnSessionByNonce: async () => ({ status: 'success', sessionId: 'unused' }),
        stopSession: async () => true,
        requestShutdown() {},
      }));
      const attempted = vi.spyOn(client, 'updateDaemonState');
      const initialReadiness = { engine: { state: 'ready' }, carrier: { state: 'ready' } } as const;
      const restartReadiness = { engine: { state: 'unavailable', errorCode: 'engine_unavailable' },
        carrier: { state: 'ready' } } as const;
      const publishWhileDisconnected = async (readiness: WorkspaceSyncRuntimeReadinessV1) => {
        attempted.mockClear();
        publishReadiness?.(readiness);
        expect(attempted).toHaveBeenCalledOnce();
        await expect(attempted.mock.results[0]?.value).rejects.toThrow('Machine socket is not connected');
      };
      await publishWhileDisconnected(initialReadiness);

      client.connect();
      await vi.waitFor(() => expect(probesWhileDown).toBeGreaterThan(0));
      io = serveSocket();
      await vi.waitFor(() => expect(controlReady.mock.calls).toEqual([[true]]), { timeout: 10_000 });

      await io.close();
      io = undefined;
      await vi.waitFor(() => expect(controlReady.mock.calls).toEqual([[true], [false]]));
      await publishWhileDisconnected(restartReadiness);
      http = servingHome();
      io = serveSocket();
      await new Promise<void>(resolve => http.listen(address.port, '127.0.0.1', resolve));
      await vi.waitFor(() => expect(controlReady.mock.calls).toEqual([[true], [false], [true]]), { timeout: 10_000 });

      expect(writes).toEqual([initialReadiness, restartReadiness].map(readiness => [
        expect.objectContaining({ status: 'running', pid: process.pid, workspaceSync: { v: 1, readiness } }),
      ]));
    } finally {
      await client?.shutdown();
      await roleActivation?.stop();
      if (io) await io.close();
      else if (http.listening) await new Promise<void>(resolve => http.close(() => resolve()));
      env.restore();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);

  it('forwards the daemon-owned inventory snapshot reader without creating a second scanner', () => {
    const readLocalServiceInventorySnapshot = vi.fn();
    const getServerFeaturesSnapshot = vi.fn();
    const resolvePeerMediationTrustRoots = vi.fn(() => []);
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      readLocalServiceInventorySnapshot,
      getServerFeaturesSnapshot,
      resolvePeerMediationTrustRoots,
    }));
    expect(runtime.readLocalServiceInventorySnapshot).toBe(readLocalServiceInventorySnapshot);
    expect(runtime.getServerFeaturesSnapshot).toBe(getServerFeaturesSnapshot);
    expect(runtime.resolvePeerMediationTrustRoots).toBe(resolvePeerMediationTrustRoots);
  });

  it('forwards the durable connected-services projection reconciler into machine cursor composition', () => {
    const reconcileConnectedServicesProjection = vi.fn();
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      reconcileConnectedServicesProjection,
    }));

    expect(runtime.reconcileConnectedServicesProjection).toBe(reconcileConnectedServicesProjection);
  });

  it('reads admitted Workflow recovery on startup and later lifecycle events while Workflows is off', async () => {
    let constructions = 0;
    let assignmentReads = 0;
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: { machineSyncClient: vi.fn(() => ({})) } as never,
      getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: false } } }) }),
      createWorkflowRecoveryForMachine: async ({ machineId }) => {
        constructions++;
        return createWorkflowRunRecoveryReader({ accountId: 'account', machineId,
          // The persisted Run transport is the boundary; recovery logic remains real.
          storage: { execute: async operation => {
            if (operation.operation !== 'recovery.list') throw new Error('Unexpected storage operation');
            assignmentReads++;
            return { candidates: [] };
          } },
          resolveAccountEncryption: async () => ({ kind: 'available',
            witness: { mode: 'plain', version: 0, contentKeyFingerprint: null } }),
          reconcileInvocation: async () => { throw new Error('Empty assignments cannot reconcile'); },
        });
      },
    }));
    await runtime.createConnectedApiMachine({ id: 'machine_1', encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    await runtime.recoverWorkflowRuns?.('startup');
    expect({ constructions, assignmentReads }).toEqual({ constructions: 1, assignmentReads: 1 });
    await runtime.recoverWorkflowRuns?.('reconnect');
    expect({ constructions, assignmentReads }).toEqual({ constructions: 1, assignmentReads: 2 });
    await runtime.recoverWorkflowRuns?.('resume');
    expect({ constructions, assignmentReads }).toEqual({ constructions: 1, assignmentReads: 3 });
  });

  it('claims admitted work and keeps its child admission current on a restricted computer with Workflows off', async () => {
    const home = await mkdtemp(join(tmpdir(), 'workflows-off-restricted-'));
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_AUTOMATION_LEASE_MS']);
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_AUTOMATION_LEASE_MS: '5000' });
    reloadConfiguration();
    const claims = vi.fn();
    vi.spyOn(axios, 'post').mockImplementation(async url => {
      if (String(url).endsWith('/runs/claim')) claims();
      return { status: 200, data: { run: null, automation: null, accountCurrentness: null } };
    });
    let worker: AutomationWorkerHandle | null | undefined;
    onTestFinished(async () => {
      await worker?.stop();
      vi.restoreAllMocks();
      env.restore();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    });
    const { installationId } = await readOrCreateInstallationIdentity();
    const homeId = 'srv_cliFixture';
    const claimsOfToken = { sub: 'account', sid: 'sign-in', provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' },
      restrictedMachine: { v: 1, homeId, machineId: 'machine_1', installationId, managedEnrollment: { managedId: 'managed', requestId: 'run' } } };
    await updateMachineRegistration(current => ({ ...current, machineId: 'machine_1', accountId: 'account', confirmedByServer: true, restrictedRunGrant: {
      v: 1, homeId, accountId: 'account', machineId: 'machine_1', installationId, managedId: 'managed', runId: 'run', automationRunId: 'run', automationId: 'automation',
      templateVersion: 1, armingGrantId: 'arming', sealedContent: 'sealed', originProof: { v: 1, accountSignature: Buffer.alloc(3309).toString('base64url') } } }));
    let shuttingDown = false;
    const firstStart = vi.spyOn(restrictedFirstStart, 'createInstalledRestrictedWorkflowFirstStartWorker');
    type CoordinatorInput = Parameters<NonNullable<Parameters<typeof createDaemonMachineBootstrapRuntime>[0]['createWorkflowRunCoordinatorForMachine']>>[0];
    const createCoordinator = vi.fn((_input: CoordinatorInput) => async () => ({ state: 'succeeded' as const }));
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      credentials: { token: `e30.${Buffer.from(JSON.stringify(claimsOfToken)).toString('base64url')}.fixture`, encryption: null },
      api: { machineSyncClient: () => ({}) } as never, resolveCurrentServerIdentityId: () => homeId,
      // The Home answered, and said no.
      getServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: false } } }) }),
      isShuttingDown: () => shuttingDown,
      createWorkflowRunCoordinatorForMachine: createCoordinator,
    }));
    await runtime.createConnectedApiMachine({ id: 'machine_1', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    worker = await runtime.startAutomationWorkerForMachine('machine_1');
    if (!worker) throw new Error('Expected the worker of a computer made for one Run');
    await worker.catchUp();
    await worker.liveWorkProducer?.read();
    expect(claims).toHaveBeenCalled();
    // The Run's steps get this computer's own admission for this Account, as long as the computer may work.
    await firstStart.mock.calls[0]![0].coordinate({ runId: 'run', accountCurrentness: { mode: 'e2ee' } } as never,
      { runDataKey: new Uint8Array(32), recipientKeyEnvelopes: [{ encryptedDataKey: 'key' }], ownerWriteRecipient: { publicKey: 'AA==' }, launchFacts: {} } as never);
    const { enrolledRunAdmission, resolveActionRequesterContext, machineActionDirectTargetTransport } = createCoordinator.mock.calls[0]![0];
    expect(machineActionDirectTargetTransport.workflowRunId).toBe('run');
    expect(enrolledRunAdmission).toMatchObject({ machineAdmission: { actorAccountId: 'account', custodianAccountId: 'account',
      machineId: 'machine_1', installationId, encryptionMode: 'e2ee' } });
    const requesterContext = await resolveActionRequesterContext?.();
    expect(requesterContext?.machineAdmission).toEqual(enrolledRunAdmission!.machineAdmission);
    expect(await requesterContext?.verifyMachineAdmissionCurrent?.()).toBe(true);
    shuttingDown = true;
    expect(await requesterContext?.verifyMachineAdmissionCurrent?.()).toBe(false);
  }, 30_000);

  it('cancels a pending recovery storage request when the daemon shuts down', async () => {
    let entered!: () => void;
    const sending = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    let receivedSignal: AbortSignal | undefined;
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: { machineSyncClient: () => ({ enqueueSessionPendingByMachine: async () => {} }) } as never,
      createWorkflowRecoveryForMachine: ({ machineId }) => createWorkflowRunRecoveryReader({ accountId: 'account', machineId,
        resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        reconcileInvocation: async () => { throw new Error('No invocation was loaded'); },
        storage: { execute: async (_operation, options) => await new Promise((_resolve, reject) => {
          receivedSignal = options?.signal;
          release = () => reject(Object.assign(new Error('cancelled'), { code: 'ERR_CANCELED' }));
          receivedSignal?.addEventListener('abort', release, { once: true });
          entered();
        }) },
      }),
    }));
    await runtime.createConnectedApiMachine({ id: 'machine_1', encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    const recovery = runtime.recoverWorkflowRuns!('startup');
    recovery.catch(() => {});
    await sending;
    try {
      expect.soft(receivedSignal).toBeInstanceOf(AbortSignal);
      await runtime.beforeShutdown();
      expect.soft(receivedSignal?.aborted).toBe(true);
    } finally { release(); await recovery.catch(() => {}); }
  });

  it('constructs one workflow recovery reader for the connected machine and forwards lifecycle triggers', async () => {
    const recover = vi.fn(async () => {});
    const createWorkflowRecoveryForMachine = vi.fn(() => recover);
    const enqueueSessionPendingByMachine = vi.fn();
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: {
        machineSyncClient: vi.fn(() => ({ enqueueSessionPendingByMachine })),
      } as never,
      createWorkflowRecoveryForMachine,
    }));
    const machine = {
      id: 'machine_1',
      encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy' as const,
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
    };

    await runtime.createConnectedApiMachine(machine);
    await runtime.recoverWorkflowRuns?.('startup');

    expect(createWorkflowRecoveryForMachine).toHaveBeenCalledWith(expect.objectContaining({
      machineId: machine.id,
      machineAdmissionTransport: expect.any(Function),
    }));
    expect(recover).toHaveBeenCalledWith('startup', expect.any(AbortSignal), undefined);
  });

  it('retires cancelled publication custody after the last approved original returns without reconnecting', async () => {
    const accountId = 'account';
    const machineId = 'publication-worker';
    const admittedRuntime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController, runtimeOptions: { pluginIds: [] },
    });
    onTestFinished(() => admittedRuntime.dispose());
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const serverId = 'srv_home';
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null };
    const origin = { discussion: { serverId, discussionId: 'discussion' }, messageId: 'question', throughSeq: 1 };
    const sessionId = 'c123456789012345678901234';
    // Stop leaves already completed children eligible for their approved returns.
    const invocationIds = ['one', 'two'];
    const originalLocalId = (invocationRecordId: string) => deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId });
    const originals = new Map<string, SessionMessageReplyProgressV1>(invocationIds.map(invocationRecordId => [originalLocalId(invocationRecordId), {
      v: 1, mode: 'wait', workflow: { purpose: 'invocation', runId, invocationRecordId },
      discussion: { discussionId: 'discussion', messageId: 'question', throughSeq: 1, participantSessionId: sessionId },
      acceptedTurnId: `turn-${invocationRecordId}`, disposition: 'observing', outcome: { kind: 'terminal_no_result' },
    }]));
    const sessionMetadata = buildSessionMetadataEnvelopeCreateFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain',
      storedContentMode: 'plain', metadata: createTestMetadata({ machineId, path: '/repo' }), agentState: null });
    const returned = new Set<string>();
    const artifacts = new Map<string, Record<string, unknown>>();
    const httpCalls: string[] = [];
    const returnMutations: unknown[] = [];
    const home = createServer(async (request, response) => {
      response.setHeader('content-type', 'application/json');
      response.setHeader('connection', 'close');
      const path = request.url?.split('?')[0] ?? '';
      httpCalls.push(`${request.method} ${path}`);
      const reply = (value: unknown, status = 200) => { response.statusCode = status; response.end(JSON.stringify(value)); };
      if (path === '/v1/features') return reply({ features: { sessions: { enabled: true, conversations: { enabled: true } },
        sharing: { enabled: true, session: { enabled: true } } }, capabilities: { serverIdentity: { serverIdentityId: serverId } } });
      if (path === '/v1/account/profile') return reply({ id: accountId });
      if (path === '/v1/account/encryption') return reply({ mode: 'plain', updatedAt: 1 });
      if (path === '/v1/account/encryption/currentness') return reply({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      if (path === '/v2/account/settings') return reply({ version: 1, content: { t: 'plain', v: {} } });
      if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1) return reply(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }));
      if (path === `/v2/sessions/${sessionId}`) return reply({ session: { ...createSessionNotificationContextFixture(sessionId),
        encryptionMode: 'plain', metadataLayoutVersion: sessionMetadata.metadataLayoutVersion,
        metadata: sessionMetadata.sharedMetadata.ciphertext, ownerMetadata: sessionMetadata.ownerMetadata } });
      const originalPrefix = `/v2/sessions/${sessionId}/messages/by-local-id/`;
      if (path.startsWith(originalPrefix) && path.endsWith('/reply')) {
        const localId = decodeURIComponent(path.slice(originalPrefix.length, -'/reply'.length));
        const progress = originals.get(localId);
        if (!progress) return reply({ v: 1, status: 'none' });
        if (request.method === 'GET') return reply({ v: 1, status: 'available', progress });
        let bytes = ''; for await (const chunk of request) bytes += chunk.toString();
        const mutation = SessionMessageReplyAccountMutationV1Schema.safeParse(JSON.parse(bytes));
        if (mutation.success && mutation.data.kind === 'discussion_publication') returnMutations.push(mutation.data.publication);
        if (!mutation.success || mutation.data.kind !== 'discussion_publication'
          || mutation.data.discussionId !== progress.discussion?.discussionId || mutation.data.messageId !== progress.discussion?.messageId
          || mutation.data.acceptedTurnId !== progress.acceptedTurnId || mutation.data.publication.kind !== 'approval_pending') {
          return reply({ v: 1, ok: false, error: 'invalid_request' });
        }
        const updated = { ...progress, returnPublication: mutation.data.publication };
        originals.set(localId, updated);
        return reply({ v: 1, ok: true, progress: updated });
      }
      if (path === '/v1/discussions/discussion/participants') return reply({ discussionId: 'discussion', ownerAccountId: accountId,
        access: 'owner', grants: [], participants: [{ participant: { kind: 'session', sessionId }, answerPolicy: 'drafts_for_approval', createdAt: 1 }] });
      if (path === '/v1/discussions/discussion') return reply({ discussion: { id: 'discussion', ownerAccountId: accountId,
        encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: 'create',
        titleContent: { t: 'plain', v: { v: 1, title: 'Question' } }, latestMessage: { id: 'question', localId: 'question', seq: 1,
          authorAccountId: accountId, accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 1 },
        messageSeq: 1, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
        capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } } });
      if (path.startsWith('/v1/artifacts')) {
        const id = decodeURIComponent(path.split('/')[3] ?? '');
        if (path.endsWith('/access/recipients')) return reply({ artifactId: id, ownerAccountId: accountId, encryptionMode: 'plain',
          access: 'owner', dataEncryptionKey: artifacts.get(id)?.dataEncryptionKey, callerDataEncryptionKey: artifacts.get(id)?.dataEncryptionKey, recipients: [] });
        if (request.method === 'GET') return reply(artifacts.get(id) ?? { error: 'not_found' }, artifacts.has(id) ? 200 : 404);
        let bytes = ''; for await (const chunk of request) bytes += chunk.toString();
        const body: Record<string, unknown> = JSON.parse(bytes);
        if (path === '/v1/artifacts' && typeof body.id === 'string') {
          if (artifacts.has(body.id)) return reply({ error: 'conflict' }, 409);
          artifacts.set(body.id, { ...body, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
          return reply(artifacts.get(body.id));
        }
        const row = artifacts.get(id);
        if (!row) return reply({ error: 'not_found' }, 404);
        if (row.headerVersion !== body.expectedHeaderVersion || row.bodyVersion !== body.expectedBodyVersion) return reply({ success: false, error: 'version-mismatch' });
        Object.assign(row, { header: body.header, body: body.body, headerVersion: Number(row.headerVersion) + 1,
          bodyVersion: Number(row.bodyVersion) + 1, seq: Number(row.seq) + 1, updatedAt: Number(row.updatedAt) + 1 });
        return reply({ success: true, headerVersion: row.headerVersion, bodyVersion: row.bodyVersion });
      }
      return reply({ error: 'not_found' }, 404);
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve())));
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing Home address');
    const serverUrl = `http://127.0.0.1:${address.port}`;
    await runWithServerHttpBaseUrl(serverUrl, async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
      onTestFinished(() => resetActiveAccountSettingsSnapshotForTests());
      const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition: { version: 1, inputs: [], defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'external.agent', localId: 'test' } },
      }, blocks: ['one', 'two'].map(id => ({ kind: 'step' as const, id,
        document: { text: 'Answer', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } })) },
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
          origin: { kind: 'direct', discussion: origin, authenticatedStarterV1: { requestRef: runId, requester: { serverId, accountId } } },
          resultDelivery: { kind: 'originating_discussion', ...origin },
          authorization: { principal: { kind: 'host' } } }, admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true } });
      if (!admitted.ok) throw new Error('Workflow admission failed');
      const storage = createWorkflowRunStorageTestkit({ accountId, machineId, runId, origin: { kind: 'direct' },
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
          binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: admitted.snapshot })) });
      const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
          rootRecordId: 'root', nextSequence: '3', frontier: { nextBlockOrdinal: 2, paused: false } } }));
      const seal = (id: string, sequence: string) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id, sequence,
          parentRecordId: id === 'root' ? null : 'root', memberOrdinal: id === 'two' ? '1' : '0', attempt: '0' },
        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: id === 'root' ? '$root' : id, scope: [] },
          blockKind: id === 'root' ? 'root' : 'step', attempt: '0', logicalInvocationRecordId: id,
          ...(id === 'root' ? {} : { execution: { kind: 'session' as const, sessionId, localInputId: originalLocalId(id) } }) } }));
      await storage.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope,
        rootInvocation: { id: 'root', contentEnvelope: seal('root', '0') } });
      await storage.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, checkpointEnvelope,
        invocations: invocationIds.map((id, index) => ({ id, sequence: String(index + 1), parentRecordId: 'root',
          memberOrdinal: String(index), lifecycle: 'completed', contentEnvelope: seal(id, String(index + 1)) })) });
      storage.requestControl('cancelled');
      const runOwner = createWorkflowAccountRunActionOwner({ storage, resolveAccountId: async () => accountId,
        definitions: { get: async () => { throw new Error('No mutable definition read'); } },
        resolveEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: path => path, randomBytes: () => { throw new Error('No plain Account keys'); } });
      const recoverySelections: unknown[] = [];
      // HTTP and Machine Socket.IO are the only substituted boundaries. The
      // bootstrap, strict packets, stored readers, publisher and settlement stay real.
      const get = axios.get.bind(axios);
      vi.spyOn(axios, 'get').mockImplementation(async (url, config) => get(new URL(url, serverUrl).pathname.startsWith('/v1/artifacts')
        ? url : serverUrl + new URL(url).pathname, config));
      const publish = createDiscussionReplyReturnPublisher({ credentials, machineId, serverId, serverHttpBaseUrl: serverUrl,
        workflowActionContext: buildWorkflowActionContext({ ...admitted.snapshot, runId }),
        signal: new AbortController().signal, isCurrent: async () => true,
        actionsSettingsProvider: { getAccountSettings: () => accountSettingsParse({}), getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
          actions: { 'discussion.reply': { approvalRequiredSurfaces: ['agent'] } } }) },
        postWorkflowMessage: async (publication, options) => {
          if (!client) throw new Error('Missing actual Machine client');
          return await client.postAgentDiscussionMessage(publication, options);
        } });
      const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
        api: await ApiClient.create(credentials), credentials, workspaceSyncHandoffAdapter: undefined,
        createWorkflowRecoveryForMachine: () => createWorkflowRunRecoveryReader({ accountId, machineId,
          storage: { execute: async (operation, options) => {
            if (operation.operation === 'recovery.list') {
              recoverySelections.push(operation.runId);
              return { candidates: storage.run().workflowCustodyState === 'pending' ? [{ run: storage.run(), parentAttempt: 0 }] : [] };
            }
            return await storage.execute(operation as WorkflowRunStorageTestkitOperation, options);
          } },
          resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
          reconcileInvocation: async () => { throw new Error('A terminal child must not execute again'); },
          onInvocationSettled: async ({ invocation }) => await createWorkflowDiscussionResultPublisher({ credentials, origin,
            isCurrent: async () => true, publish,
          })({ runId, invocation }),
        }),
      }));
      const client = await runtime.createConnectedApiMachine({ id: machineId, encryptionMode: 'plain',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
      if (!client) throw new Error('Missing actual Machine client');
      try {
        const publications: unknown[] = [];
        const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, raw) => {
          if (event !== DISCUSSION_AGENT_POST_EVENT_V1) throw new Error('Unexpected native work');
          const packet = DiscussionMachinePublicationV2Schema.parse(raw);
          if (packet.operation !== 'approved_replay' || !packet.publication.replyReturn?.workflow) throw new Error('Expected Workflow approval replay');
          const publication = packet.publication;
          const localId = publication.replyReturn!.requestLocalId;
          const progress = originals.get(localId);
          if (!progress || progress.acceptedTurnId !== publication.replyReturn!.acceptedTurnId
            || progress.returnPublication?.kind !== 'approval_pending'
            || progress.returnPublication.artifactId !== publication.draftReview.artifactId) throw new Error('Expected retained original approval');
          const { returnPublication: _publication, ...original } = progress;
          originals.set(localId, { ...original, disposition: 'returned', returnedInputLocalId: publication.request.localId });
          returned.add(localId);
          publications.push(packet);
          return { v: 1, ok: true, value: { messageSeq: publications.length + 1, message: { id: `reply-${publications.length}`,
            discussionId: 'discussion', localId: publication.request.localId, seq: publications.length + 1, authorAccountId: accountId,
            accountActor: { v: 1, accountId, profile: null }, producerV1: { v: 1, kind: 'agent', sessionId },
            content: publication.request.content, mentionedAccountIds: [], createdAt: 1 } } };
        } });
        Reflect.set(client, 'socket', socket);
        await runtime.recoverWorkflowRuns?.('startup');
        expect(storage.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'pending' });
        expect(publications).toHaveLength(0);
        const store = createCliApprovalsArtifactStore({ credentials, serverId, serverHttpBaseUrl: serverUrl });
        const currentness = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({ credentials, machineId, serverId,
          serverApiUrl: serverUrl });
        if (!currentness) throw new Error('Missing approval currentness');
        const { executor } = createCliActionExecutorHarness({ token: credentials.token, credentials, sessionId: '', mode: 'plain', ctx: null,
          serverId, serverIdentityId: serverId, serverHttpBaseUrl: serverUrl,
          postAgentDiscussionMessage: async (request, options) => {
            if (!options?.approvedActionReplay) throw new Error('Expected recorded approval execution');
            return await createApprovedDiscussionAgentPublisher({ credentials, machineId, serverId, serverUrl,
              isApprovalExecutionOriginCurrent: currentness, publish: (publication, options) => client.postAgentDiscussionMessage(publication, options),
              executeSourceAction: async (actionId, input, context) => actionId === 'workflow.run.invocations.get'
                ? { ok: true, result: await runOwner.execute({ actionId, input: WorkflowInvocationGetRequestV1Schema.parse(input), context }) }
                : { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' },
            })(request, { ...options, approvedActionReplay: options.approvedActionReplay, callerAuthority: 'present_user' });
          },
        }, { isApprovalExecutionOriginCurrent: currentness });
        for (const id of invocationIds) {
          // Startup owns the first Ask; the first committed return wakes the
          // same reader to reach the second. The test never requests a retry.
          const { artifactId, captured } = await vi.waitFor(async () => {
            const candidates = await Promise.all([...artifacts.keys()].map(async artifactId => ({ artifactId,
              request: await store.approvalsGet({ artifactId }) })));
            const pending = candidates.find(({ request }) => request?.v === 2 && request.status === 'open'
              && request.executionOriginV1.discussionReplyReturn && 'requestLocalId' in request.executionOriginV1.discussionReplyReturn
              && request.executionOriginV1.discussionReplyReturn.requestLocalId === originalLocalId(id));
            if (pending?.request?.v !== 2) throw new Error(`Missing ${id} publication approval ${JSON.stringify({ httpCalls, returnMutations })}`);
            expect(originals.get(originalLocalId(id))?.returnPublication).toEqual({ kind: 'approval_pending', artifactId: pending.artifactId });
            return { artifactId: pending.artifactId, captured: pending.request };
          });
          const updatedAtMs = captured.updatedAtMs + 1;
          const decision = { kind: 'approve' as const, authority: 'present_user' as const, decidedAtMs: updatedAtMs };
          const checks = captured.automaticChecks;
          if (checks) expect(checks).toMatchObject({ phase: 'consent', selectionStatus: 'ready', humanApprovalRequired: true, selected: [], consents: [] });
          const approved = ApprovalRequestV2Schema.parse({ ...captured, status: 'approved', updatedAtMs, decision,
            ...(checks ? { automaticChecks: { ...checks, phase: 'passed', humanDecision: decision } } : {}) });
          expect(await store.approvalsUpdate({ artifactId, request: approved })).toEqual({ ok: true });
          const replayed = await runWithServerHttpBaseUrl(serverUrl, () => executor.replayApprovedApprovalRequest({ artifactId,
            callerAuthority: 'present_user', currentAccount: { accountId, serverId, serverIdentityId: serverId } }));
          expect(replayed, JSON.stringify({ replayed, httpCalls })).toMatchObject({ ok: true, result: { status: 'executed' } });
          if (id === 'one') {
            await vi.waitFor(() => expect(recoverySelections).toEqual([undefined, runId]));
            expect(storage.run().workflowCustodyState).toBe('pending');
            expect(publications).toHaveLength(1);
          }
        }
        await vi.waitFor(() => expect(storage.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'settled' }));
        expect([...returned]).toEqual(invocationIds.map(originalLocalId));
        expect(publications).toHaveLength(2);
        expect(recoverySelections).toEqual([undefined, runId, runId]);
      } finally { await client.shutdown(); vi.restoreAllMocks(); }
    });
  });

  it('forwards the daemon runtime-open attestation reader into machine bootstrap', () => {
    const awaitAgentSessionOpen = vi.fn();
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      awaitAgentSessionOpen,
    }));

    expect(runtime.awaitAgentSessionOpen).toBe(awaitAgentSessionOpen);
  });

  it('connects the registered machine through the canonical API client', async () => {
    const apiMachine = { enqueueSessionPendingByMachine: vi.fn() };
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: { machineSyncClient: () => apiMachine } as never,
    }));
    const machine = {
      id: 'machine_1', encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' as const,
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    };
    expect(await runtime.createConnectedApiMachine(machine)).toBe(apiMachine);
  });

  it('asks the Home what this computer is to start on every connection, because one that slept goes on in the same process', async () => {
    const asked = vi.fn();
    const post = vi.spyOn(axios, 'post').mockImplementation(async url => {
      expect(new URL(String(url)).pathname).toBe('/v1/machines/managed/home-creation');
      asked();
      return { status: 200, data: { creation: null } };
    });
    onTestFinished(() => { post.mockRestore(); });
    const machineSyncClient = vi.fn((..._args: unknown[]) => ({ enqueueSessionPendingByMachine: vi.fn() }));
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: { machineSyncClient } as never, resolveCurrentServerIdentityId: () => `srv_${'c'.repeat(32)}`,
    }));
    await runtime.createConnectedApiMachine({
      id: 'machine_1', encryptionKey: new Uint8Array(32), encryptionVariant: 'legacy' as const,
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    });
    const { onMachineControlReadinessChange } = machineSyncClient.mock.calls[0]![2] as { onMachineControlReadinessChange(ready: boolean): void };
    onMachineControlReadinessChange(true);
    await vi.waitFor(() => { expect(asked).toHaveBeenCalledTimes(1); });
    await new Promise(resolve => setImmediate(resolve));
    onMachineControlReadinessChange(false);
    onMachineControlReadinessChange(true);
    await vi.waitFor(() => { expect(asked).toHaveBeenCalledTimes(2); });
  });

  it('publishes the worker to shutdown ownership before downstream bootstrap can continue', async () => {
    const worker: AutomationWorkerHandle = {
      liveWorkProducer: { read: () => ({ coverage: 'complete', items: [] }), subscribe: () => () => {} },
      stop: vi.fn(),
      refreshAssignments: vi.fn(async () => {}),
      catchUp: vi.fn(async () => {}),
      pause: vi.fn(),
      resume: vi.fn(),
      handleServerUpdate: vi.fn(),
    };
    automationWorkerMocks.startAutomationWorker.mockReturnValueOnce(worker);
    let shutdownOwnedWorker: AutomationWorkerHandle | null = null;
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      onAutomationWorkerStarted: (startedWorker) => {
        shutdownOwnedWorker = startedWorker;
      },
    }));

    const startedWorker = await runtime.startAutomationWorkerForMachine('machine_1');
    expect(startedWorker).toBe(worker);
    expect(shutdownOwnedWorker).toBe(worker);

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(
      (() => undefined as never) as typeof process.exit,
    );
    try {
      // This is the barrier between factory publication and the next bootstrap
      // action (Memory/onMachineSyncRuntime). Shutdown must retain this exact
      // early handle rather than wait for the later runtime result.
      await cleanupAndShutdown({
        source: 'happier-cli',
        processEnv: {},
        resolvePositiveIntEnv: (_raw, fallback) => fallback,
        restartOnStaleVersionAndHeartbeat: null,
        connectedServiceRefreshLoopHandle: null,
        connectedServiceQuotasLoopHandle: null,
        apiMachine: null,
        machineConnectionStateCleanup: null,
        automationWorker: shutdownOwnedWorker,
        roleActivations: null,
        trackedSessionCount: 0,
        stopDirectPeerServer: async () => {},
        stopTailscaleTransferServeLifecycle: async () => {},
        stopControlServer: async () => {},
        stopKeepAwake: async () => {},
        daemonLockHandle: null,
        releaseDaemonLock: async () => {},
      });
      expect(worker.stop).toHaveBeenCalledOnce();
      expect(exitSpy).toHaveBeenCalledWith(0);
    } finally {
      exitSpy.mockRestore();
    }
  });

  it.each(['service shutdown', 'Workflow Cancel'] as const)('settles an active direct Run on %s', async reason => {
    const cancel = reason === 'Workflow Cancel';
    const home = await mkdtemp(join(tmpdir(), 'workflow-shutdown-custody-'));
    const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL']);
    envScope.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: 'http://workflow-shutdown.test' });
    reloadConfiguration();
    const machineId = 'machine_1';
    const accountId = 'account_1';
    const runId = 'b0132f42-6ca5-4acd-84c8-2c5a92c43606';
    const homeId = 'srv_workflow_shutdown';
    const credentials = { token: `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null };
    const currentness = { mode: 'plain', version: 1, contentKeyFingerprint: null } as const;
    const resumeReview = createDeferred();
    const finishRename = createDeferred();
    let reviewing = false;
    let scratch: string | undefined;
    let shutdown: Promise<void> | undefined;
    let worker: AutomationWorkerHandle | null = null;
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
    try {
      const installation = await readOrCreateInstallationIdentity();
      const attribution = { serverId: configuration.activeServerId, accountId, machineId, installationId: installation.installationId };
      const path = requesterSessionCredentialPath({ happyHomeDir: home, sessionId: runId, scope: 'workflow_trigger', attribution });
      const snapshot = await materializeWorkflowAcceptedSnapshotV1({
        definition: { version: 1, defaults: {
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        }, blocks: [{ kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } }],
          ...(cancel ? { alwaysAtEnd: [{ kind: 'action', id: 'cleanup', actionId: 'machines.command.run',
            input: { command: { kind: 'literal', value: 'cleanup' } } }] } : {}) },
        context: { source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' },
          workspaceTarget: { project: { machineId, directory: home, checkoutRootPath: home } },
          authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
          readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
        },
      });
      if (!snapshot.ok) throw new Error(snapshot.error.code);
      const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: snapshot.snapshot,
      }));
      const storage = createWorkflowRunStorageTestkit({ runId, accountId, machineId, state: 'claimed',
        origin: { kind: 'direct' }, acceptedEnvelope, hasCleanup: cancel });
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { ...currentness, updatedAt: 1, signingKeyFingerprint: null } };
        if (url.endsWith('/v3/automations/worker/run-lifecycle')) return { data: { sources: [] } };
        return { data: { assignments: [], settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } } };
      });
      let claimed = false;
      vi.spyOn(axios, 'post').mockImplementation(async url => {
        if (url.endsWith('/workflow-storage')) return { data: { runs: [storage.run()] } };
        if (claimed || !url.endsWith('/runs/claim')) return { data: { run: null, automation: null, accountCurrentness: null } };
        claimed = true;
        return { data: { automation: null, accountCurrentness: currentness, run: { id: runId, automationId: null,
          attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: 0, recipeKind: 'workflow-v2', triggerRetired: false,
          origin: { kind: 'direct' }, triggerId: null, workflowAcceptedSnapshotEnvelope: acceptedEnvelope } } };
      });
      const { startAutomationWorker: startRealWorker } = await vi.importActual<typeof import('../automation/automationWorker')>('../automation/automationWorker');
      automationWorkerMocks.startAutomationWorker.mockImplementationOnce(params => startConnectedAutomationWorker(startRealWorker, params));
      admitWorkflowRequester();
      const admittedRequester = homeAdmission.admitted;
      const commands: Array<{ request: unknown; requester: unknown }> = [];
      const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
        api: { machineSyncClient: () => ({
          invokeLocalMachineAction: (method: string, request: unknown, options?: { rpcContext?: { requesterSessionBootstrap?: unknown } }) => {
            if (method !== RPC_METHODS.BASH) throw new Error(`Unexpected Machine request: ${method}`);
            commands.push({ request, requester: options?.rpcContext?.requesterSessionBootstrap });
            return { success: true, exitCode: 0, stdout: '', stderr: '' };
          },
        }) } as never, credentials,
        resolveCurrentServerIdentityId: () => homeId,
        createWorkflowRunCoordinatorForMachine: ({ machineActionDirectTargetTransport, requesterWorkAttributionV1 }) => {
          if (!machineActionDirectTargetTransport) throw new Error('Missing Workflow Machine transport');
          const actionContext = { surface: 'cli', authority: 'account_automation', callerPermissionMode: 'yolo',
            bypassApprovals: true } as const;
          const executor = createActionExecutor({
            machineCommandRun: async (input, context) => {
              // Enter the installed Machine transport at the command effect.
              const answer = await machineActionDirectTargetTransport.invoke(RPC_METHODS.BASH, input, {
                signal: context.signal,
                localActionContext: {
                  executionRunWorkflowRunId: context.executionRunWorkflowRunId,
                  requesterWorkAttributionV1: context.requesterWorkAttributionV1,
                },
              });
              if (answer && typeof answer === 'object' && 'success' in answer && answer.success === true) {
                return { exitCode: 0, stdout: '', stderr: '' };
              }
              return { ok: false, errorCode: 'action_failed', error: 'Machine did not run cleanup' };
            },
          });
          const coordinate = createProductionWorkflowRunCoordinator({
            token: credentials.token, accountId, machineId, storage, requesterWorkAttributionV1,
            resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
            isAcceptedAuthorizationCurrent: async () => true,
            resolveControllerContext: async () => actionContext,
            onReviewEntered: async () => { reviewing = true; await resumeReview.promise; },
            workspaceScm: { realizeWorktree: async () => { throw new Error('unexpected_worktree'); },
              inspectLocation: async () => null, verifyRecordedWorkspace: async () => 'available' },
            execution: { credentials, serverId: attribution.serverId,
              action: { executor, buildContext: async execution => ({
                ...buildWorkflowActionContext(execution, requesterWorkAttributionV1), ...actionContext, serverId: attribution.serverId,
                externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: home } },
              }), observeRun: async () => { throw new Error('Unexpected child Run'); } },
              machineAdmissionTransport: async () => { throw new Error('unexpected_session_input'); },
              resolveExistingSessionConversation: async () => null,
              detachedRun: { actionExecutor: { execute: async () => { throw new Error('unexpected_action'); } },
                buildActionContext: () => ({ surface: 'cli', authority: 'account_automation' }) } },
          });
          return async claim => {
            claim.signal?.addEventListener('abort', () => resumeReview.resolve(), { once: true });
            return await coordinate(claim);
          };
        },
      }));
      await runtime.createConnectedApiMachine({ id: machineId, encryptionMode: 'plain',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
      worker = await runtime.startAutomationWorkerForMachine(machineId);
      if (!worker) throw new Error('worker was unavailable');
      worker.handleServerUpdate({ id: 'queued-direct-run', seq: 1, createdAt: 1, body: {
        t: 'automation-run-updated', runId, automationId: null, state: 'queued', scheduledAt: 1,
        startedAt: null, finishedAt: null, updatedAt: 1, machineId: null, targetMachineId: machineId,
      } });
      await expect.poll(() => reviewing).toBe(true);
      if (cancel) {
        storage.requestControl('cancel_requested');
        worker.handleServerUpdate({ id: 'cancel-active-run', seq: 2, createdAt: 2, body: {
          t: 'automation-run-updated', runId, automationId: null, state: 'running', scheduledAt: 1,
          startedAt: 1, finishedAt: null, updatedAt: 2, machineId, targetMachineId: machineId,
          attempt: 1, workflowControl: 'cancel_requested',
        } });
        await expect.poll(() => storage.run().state).toBe('cancelled');
        expect(commands).toEqual([
          { request: expect.objectContaining({ command: 'cleanup' }), requester: admittedRequester },
        ]);
        return;
      }
      const { readFile, access } = await import('node:fs/promises');
      expect(JSON.parse(await readFile(path, 'utf8')).retireWhenIdle).toBeUndefined();
      // The only wake was queued. The production bootstrap's coordinator finally
      // owns this retirement write when the stopped claim unwinds.
      custodyRenameBarrier.beforeRename = async (source, target) => {
        if (target !== path) return;
        scratch = source;
        await finishRename.promise;
      };
      shutdown = cleanupAndShutdown({
        source: 'happier-cli', processEnv: {}, resolvePositiveIntEnv: (_raw, fallback) => fallback,
        restartOnStaleVersionAndHeartbeat: null, connectedServiceRefreshLoopHandle: null,
        connectedServiceQuotasLoopHandle: null, apiMachine: null, machineConnectionStateCleanup: null,
        automationWorker: worker, trackedSessionCount: 0,
        ...{ roleActivations: null, memoryWorker: null, voiceInferenceWorker: null },
        stopDirectPeerServer: async () => {}, stopTailscaleTransferServeLifecycle: async () => {},
        stopControlServer: async () => {}, stopKeepAwake: async () => {},
        daemonLockHandle: null, releaseDaemonLock: async () => {},
      });
      await expect.poll(() => scratch).toBeDefined();
      expect(JSON.parse(await readFile(scratch!, 'utf8')).retireWhenIdle).toBe(true);
      expect(exit).not.toHaveBeenCalled();
      finishRename.resolve();
      await shutdown;
      expect(exit).toHaveBeenCalledOnce();
      expect(JSON.parse(await readFile(path, 'utf8')).retireWhenIdle).toBe(true);
      await expect(access(scratch!)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      resumeReview.resolve();
      finishRename.resolve();
      await shutdown;
      await worker?.stop();
      if (scratch) {
        const { access } = await import('node:fs/promises');
        await expect.poll(() => access(scratch!).then(() => true, () => false)).toBe(false);
      }
      custodyRenameBarrier.beforeRename = undefined;
      homeAdmission.admitted = null;
      vi.restoreAllMocks();
      envScope.restore();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    }
  });

  it.each(['before', 'after', 'different sign-in', 'cancel while Home Settings are offline', 'helper Stop after Cancel'] as const)('opens scheduled Run Settings only with the installed sign-in (%s)', async (delivery) => {
    const home = await mkdtemp(join(tmpdir(), 'workflow-machine-root-'));
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
      'HAPPIER_API_TOKEN', 'HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE']);
    const serverId = 'workflow-root-profile';
    const homeId = 'srv_workflow_root';
    const serverUrl = 'https://workflow-root.invalid';
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: serverId, HAPPIER_SERVER_URL: serverUrl,
      HAPPIER_API_TOKEN: undefined, HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE: undefined });
    reloadConfiguration();
    let worker: AutomationWorkerHandle | null = null;
    let channel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | undefined;
    const cancelWhileOffline = delivery === 'cancel while Home Settings are offline';
    type State = ReturnType<import('@/api/client/retryHomeOperation').HomeReadConnection['read']>;
    const homeListeners = new Set<(state: State) => void>();
    const homeReadConnection = {
      read: (): State => ({ phase: 'offline' }),
      subscribe(listener: (state: State) => void) {
        homeListeners.add(listener);
        return () => { homeListeners.delete(listener); };
      },
    };
    try {
      const profile = { id: serverId, name: 'Workflow', serverUrl, webappUrl: serverUrl,
        createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact' as const,
        homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1, homeServerIdentityId: homeId,
          canonicalServerUrl: serverUrl, revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] }) };
      await updateSettings(settings => ({ ...settings, activeServerId: serverId, servers: { [serverId]: profile } }));
      reloadConfiguration();
      channel = await createRequesterCurrentnessSocketHarness();
      const machineId = 'machine_1';
      const accountId = 'workflow-root-account';
      const runId = 'b0132f42-6ca5-4acd-84c8-2c5a92c43607';
      const automationId = 'retained-automation';
      const triggerId = AutomationTriggerIdSchema.parse('retained-schedule');
      const signIn = { sub: accountId, extras: { session: 'released-session' } };
      const token = `e30.${Buffer.from(JSON.stringify(signIn)).toString('base64url')}.fixture`;
      const machineKey = new Uint8Array(32).fill(17);
      const contentRoot = new Uint8Array(32).fill(23);
      await writeCredentialsDataKey({ token, machineKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey });
      const installed = await readStoredCredentials({ serverId });
      if (installed?.encryption?.type !== 'dataKey') throw new Error('Expected the stored predecessor credential');
      // The delivery owner persists this exact credential before posting ACK.
      const persistDeliveredRoot = async () => {
        expect(await commitMachineContentRootToCredentials(serverId, installed, contentRoot)).toBe(true);
      };
      if (delivery === 'before' || delivery === 'helper Stop after Cancel' || cancelWhileOffline) await persistDeliveredRoot();
      const credentials = await readStoredCredentials({ serverId });
      if (!credentials) throw new Error('Expected the launch credential');

      const enrolled = { ...installed, encryption: { ...installed.encryption, contentRoot } };
      const { data: currentness } = await createAccountEncryptionCurrentnessRequestFixture(enrolled)();
      const { mode, version, contentKeyFingerprint } = currentness;
      const ciphertext = sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        kind: 'account_settings', material: { type: 'contentRoot', contentRoot },
        payload: { workDepthLimit: 5 }, randomBytes,
      });
      vi.spyOn(axios, 'get').mockImplementation(async (url, options) => {
        if (url.includes('/v1/account/') || url.endsWith('/v2/account/settings')) {
          expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        }
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
        if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { ...currentness, accountScopedWriteV2At: 1 } };
        if (url.endsWith('/v2/account/settings')) {
          if (cancelWhileOffline) throw new axios.AxiosError('Home Settings unavailable', 'ECONNRESET');
          return { status: 200, data: { content: { t: 'encrypted', c: ciphertext }, version: 3 } };
        }
        if (url.endsWith('/v3/automations/worker/run-lifecycle')) return { data: { sources: [] } };
        if (url.endsWith('/v3/automations/worker/assignments')) return {
          data: { assignments: [], settings: { maxActiveRunsPerMachine: DEFAULT_AUTOMATION_V3_MAX_ACTIVE_RUNS_PER_MACHINE } },
        };
        throw new Error(`Unexpected fixture GET ${url}`);
      });
      let available = false;
      const evidence = { v: 1 as const, kind: 'schedule' as const, scheduledFor: 1 };
      const scheduledRun = AutomationV3WorkerClaimResponseSchema.parse({
        accountCurrentness: { mode, version, contentKeyFingerprint },
        automation: { id: automationId, name: 'Retained', enabled: true },
        run: { id: runId, automationId, attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: 0,
          recipeKind: 'legacy', triggerId, triggerRetired: false, causeWorkDepth: 0,
          cause: { kind: 'trigger', triggerKind: 'schedule', triggerId, triggerRevision: 0, occurredAt: 1,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }), evidence: { scheduledFor: 1 } },
          executionInputEnvelope: JSON.stringify({ kind: 'happier_automation_run_execution_input_v1', targetType: 'existing_session',
            templateVersion: 1, templateCiphertext: AUTOMATION_TEMPLATE_V02_EXISTING_ENCRYPTED,
            origin: { kind: 'scheduled', scheduledFor: 1 } }) },
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, _body, options) => {
        if (!url.endsWith('/runs/claim') || !available) return { data: { run: null, automation: null, accountCurrentness: null } };
        expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
        available = false;
        return { data: scheduledRun };
      });
      const warning = vi.spyOn(logger, 'warn');
      const admittedRuns: { runId: string; settingsVersion?: number; workDepthLimit?: number | null }[] = [];
      const { startAutomationWorker: startRealWorker } = await vi.importActual<typeof import('../automation/automationWorker')>('../automation/automationWorker');
      let claimWorkSignal: AbortSignal | undefined;
      const reached: string[] = [];
      const answers: unknown[] = [];
      type WorkerParams = Parameters<typeof startRealWorker>[0];
      automationWorkerMocks.startAutomationWorker.mockImplementationOnce((params: WorkerParams) =>
        startConnectedAutomationWorker(startRealWorker, { ...params, coordinateWorkflowRun: (claim, ...args) => {
          claimWorkSignal = claim.signal;
          return params.coordinateWorkflowRun!(claim, ...args);
        } }));
      await readOrCreateInstallationIdentity();
      const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
        credentials, requesterServerId: serverId,
        api: { machineSyncClient: () => ({
          ...(cancelWhileOffline ? { homeReadConnection } : {}),
          invokeLocalMachineAction: async (method: string) => {
            reached.push(method);
            return { ok: true };
          },
        }) } as never,
        resolveCurrentServerIdentityId: () => homeId,
        // The real Machine transport must open the signed Home Settings before
        // the Run can hand off to its coordinator. The receiver records that handoff.
        createWorkflowRunCoordinatorForMachine: ({ savedSecretOperationContext, machineActionDirectTargetTransport }) => async claim => {
          const settings = savedSecretOperationContext?.readSnapshot();
          if (delivery === 'helper Stop after Cancel') {
            answers.push(await machineActionDirectTargetTransport.invoke('execution.run.get', { runId: 'helper' }));
            worker!.handleServerUpdate({ id: 'cancel-retained-run', seq: 2, createdAt: 2, body: {
              t: 'automation-run-updated', runId, automationId, state: 'running', scheduledAt: 1,
              startedAt: 1, finishedAt: null, updatedAt: 2, machineId, targetMachineId: machineId,
              attempt: 1, workflowControl: 'cancel_requested',
            } });
            answers.push({ cancelled: claim.signal?.aborted, storageStillOpen: !claim.storageSignal?.aborted });
            answers.push(await machineActionDirectTargetTransport.invoke('execution.run.stop', { runId: 'helper' }));
          }
          admittedRuns.push({ runId: claim.runId, settingsVersion: settings?.settingsVersion,
            workDepthLimit: settings?.settings.workDepthLimit });
          return { state: 'succeeded' };
        },
      }));
      await runtime.createConnectedApiMachine({ id: machineId, encryptionMode: 'e2ee', encryptionKey: new Uint8Array(32).fill(7), encryptionVariant: 'dataKey',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
      worker = await runtime.startAutomationWorkerForMachine(machineId);
      if (!worker) throw new Error('Expected the ordinary Automation worker');
      if (delivery === 'after') await persistDeliveredRoot();
      if (delivery === 'different sign-in') {
        const replacement = { sub: accountId, sid: 'replacement-sign-in', provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } };
        await writeStoredCredentialsForServerId(serverId, {
          ...enrolled, token: `e30.${Buffer.from(JSON.stringify(replacement)).toString('base64url')}.fixture`,
        });
      }
      available = true;
      worker.handleServerUpdate({ id: 'queued-retained-run', seq: 1, createdAt: 1, body: {
        t: 'automation-run-updated', runId, automationId, state: 'queued', scheduledAt: 1,
        startedAt: null, finishedAt: null, updatedAt: 1, machineId: null, targetMachineId: machineId,
      } });
      if (cancelWhileOffline) {
        await vi.waitFor(() => expect(homeListeners.size).toBe(1));
        worker.handleServerUpdate({ id: 'cancel-retained-run', seq: 2, createdAt: 2, body: {
          t: 'automation-run-updated', runId, automationId, state: 'running', scheduledAt: 1,
          startedAt: 1, finishedAt: null, updatedAt: 2, machineId, targetMachineId: machineId,
          attempt: 1, workflowControl: 'cancel_requested',
        } });
        expect(claimWorkSignal?.aborted).toBe(true);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(admittedRuns).toEqual([]);
        expect(homeListeners.size, 'requester Settings still waiting after Workflow Cancel').toBe(0);
        return;
      }
      const refusal = () => warning.mock.calls.flatMap(([, fields]) =>
        fields && typeof fields === 'object' && 'runId' in fields && fields.runId === runId && 'errorCode' in fields
          ? [fields.errorCode] : [])[0];
      await expect.poll(() => admittedRuns.length > 0 || refusal()).toBeTruthy();
      if (delivery === 'helper Stop after Cancel') {
        expect(answers).toEqual([{ ok: true }, { cancelled: true, storageStillOpen: true }, { ok: true }]);
        expect(reached).toEqual(['execution.run.get', 'execution.run.stop']);
        return;
      }
      // A key delivered after start is used by the fresh daemon that replaces this one.
      expect({ admittedRuns, refusal: refusal() }).toEqual(delivery === 'before'
        ? { admittedRuns: [{ runId, settingsVersion: 3, workDepthLimit: 5 }], refusal: undefined }
        : { admittedRuns: [], refusal: 're_link_required' });
    } finally {
      await worker?.stop();
      await channel?.close();
      vi.restoreAllMocks();
      env.restore();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    }
  });

  it('holds the admitted requester transport until coordination finishes', async () => {
    const home = await mkdtemp(join(tmpdir(), 'workflow-requester-'));
    const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    onTestFinished(async () => {
      envScope.restore();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    });
    const { installationId } = await readOrCreateInstallationIdentity();
    const enqueueSessionPendingByMachine = vi.fn();
    const apiMachine = { enqueueSessionPendingByMachine, dispatchSessionServerStart: vi.fn() } as never;
    const coordinateWorkflowRun = vi.fn(async () => {
      expect(homeAdmission.cleanupOnFailure).not.toHaveBeenCalled();
      return { state: 'succeeded' as const };
    });
    const createWorkflowRunCoordinatorForMachine = vi.fn(() => coordinateWorkflowRun);
    automationWorkerMocks.startAutomationWorker.mockReturnValueOnce({
      stop: vi.fn(), catchUp: async () => {}, refreshAssignments: vi.fn(), pause: vi.fn(), resume: vi.fn(), handleServerUpdate: vi.fn(),
    });
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: { machineSyncClient: vi.fn(() => apiMachine) } as never,
      createWorkflowRunCoordinatorForMachine,
    }));

    await runtime.createConnectedApiMachine({ id: 'machine_1' } as never);
    await runtime.startAutomationWorkerForMachine('machine_1');

    const workerParams = automationWorkerMocks.startAutomationWorker.mock.calls.at(-1)![0] as Parameters<typeof startAutomationWorker>[0];
    // Without the admitted Run's Home evidence the worker parks the claim (74de158cc9a).
    await expect(workerParams.coordinateWorkflowRun?.({} as never, { kind: 'installed', credentials: workerParams.credentials }))
      .rejects.toMatchObject({ code: 'source_unavailable' });
    expect(createWorkflowRunCoordinatorForMachine).not.toHaveBeenCalled();

    const { savedSecretOperationContext, requester: fixture } = admitWorkflowRequester();
    const requester = { ...fixture, attribution: { ...fixture.attribution, installationId } };
    try {
      await expect(workerParams.coordinateWorkflowRun?.({ runId: 'run_1' } as never, { kind: 'requester', ...requester }))
        .resolves.toEqual({ state: 'succeeded' });
    } finally {
      homeAdmission.admitted = null;
    }
    expect(createWorkflowRunCoordinatorForMachine).toHaveBeenCalledWith({
      machineId: 'machine_1',
      runCredentials: { kind: 'requester', ...requester },
      savedSecretOperationContext,
      requesterWorkAttributionV1: requester.attribution,
      onCommittedTransition: expect.any(Function),
      machineAdmissionTransport: expect.any(Function),
      machineActionDirectTargetTransport: expect.objectContaining({
        machineId: 'machine_1',
        invoke: expect.any(Function),
      }),
      runActionOperation: expect.any(Function),
      resolveActionRequesterContext: expect.any(Function),
      invokeProjectFilesSource: expect.any(Function),
    });
    expect(coordinateWorkflowRun).toHaveBeenCalledOnce();
    expect(homeAdmission.cleanupOnFailure).toHaveBeenCalledOnce();
  });

  it('starts an encrypted guest\'s due schedule with the Workflow kept here and that Run\'s own key', async () => {
    const home = await mkdtemp(join(tmpdir(), 'workflow-retained-schedule-'));
    const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    onTestFinished(async () => {
      homeAdmission.admitted = null;
      envScope.restore();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    });
    const installation = await readOrCreateInstallationIdentity();
    const { installationId } = installation;
    const claims: WorkflowClaimForCoordination[] = [];
    const createWorkflowRunCoordinatorForMachine = vi.fn(() => async (claim: WorkflowClaimForCoordination) => {
      claims.push(claim);
      return { state: 'succeeded' as const };
    });
    automationWorkerMocks.startAutomationWorker.mockReturnValueOnce({
      stop: vi.fn(), catchUp: async () => {}, refreshAssignments: vi.fn(), pause: vi.fn(), resume: vi.fn(), handleServerUpdate: vi.fn(),
    });
    const homeId = 'srv_retained_schedule';
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      api: { machineSyncClient: vi.fn(() => ({ enqueueSessionPendingByMachine: vi.fn(), dispatchSessionServerStart: vi.fn() })) } as never,
      resolveCurrentServerIdentityId: () => homeId, createWorkflowRunCoordinatorForMachine,
    }));
    await runtime.createConnectedApiMachine({ id: 'machine_1' } as never);
    await runtime.startAutomationWorkerForMachine('machine_1');
    const workerParams = automationWorkerMocks.startAutomationWorker.mock.calls.at(-1)![0] as Parameters<typeof startAutomationWorker>[0];
    admitWorkflowRequester();
    const attribution = { serverId: configuration.activeServerId, accountId: 'guest', machineId: 'machine_1', installationId };
    const { material, armedWorkflow, accountCurrentness, automationCause, accountXWingPublicKey } = await createRetainedArmedWorkflowFixture({
      homeId, accountId: 'guest', automationId: 'automation-1', triggerId: 'd64b55a0-33b9-4fdd-b878-c46459a57988', machineId: 'machine_1', installationId,
    }, await readOrCreateInstallationXWingSeed(installation));
    await expect(workerParams.coordinateWorkflowRun?.({ runId: 'run_1', automationId: 'automation-1', attempt: 1, expectedRevision: 1,
      accountCurrentness, automationCause, definitionEnvelope: 'sealed-for-the-guest' },
    { kind: 'requester', credentials: { token: 'guest-token', encryption: null }, attribution,
      armedWorkflow: { triggerId: automationCause.kind === 'trigger' ? automationCause.triggerId : '', sealedStart: armedWorkflow } })).resolves.toEqual({ state: 'succeeded' });
    expect(claims).toMatchObject([{ runId: 'run_1', restrictedFirstStart: { definition: material.definition, accountId: 'guest' } }]);
    expect(createWorkflowRunCoordinatorForMachine).toHaveBeenCalledWith(expect.objectContaining({ runCredentials: expect.objectContaining({
      credentials: expect.objectContaining({ token: 'guest-token', encryption: null, accountXWingPublicKey }) }) }));
  });

  it('coordinates and recovers an admitted Workflow after the Home switches Workflows off', async () => {
    const home = await mkdtemp(join(tmpdir(), 'workflow-admitted-feature-'));
    const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    envScope.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    onTestFinished(async () => {
      homeAdmission.admitted = null;
      envScope.restore();
      reloadConfiguration();
      await rm(home, { recursive: true, force: true });
    });
    await readOrCreateInstallationIdentity();
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account_1' })).toString('base64url')}.fixture`;
    const enabledFeatures = {
      status: 'ready' as const,
      provenance: 'authenticated' as const,
      features: {
        features: {
          automations: { enabled: true },
          workflows: { enabled: true },
        },
        capabilities: {},
      },
    };
    const disabledFeatures = {
      ...enabledFeatures,
      features: {
        ...enabledFeatures.features,
        features: {
          automations: { enabled: true },
          workflows: { enabled: false },
        },
      },
    };
    const fetchSnapshot = vi.fn().mockResolvedValueOnce(enabledFeatures).mockResolvedValueOnce(disabledFeatures);
    const featureStore = createServerFeaturesSnapshotStore({ fetchSnapshot });
    await featureStore.refresh();
    const coordinatedOutcome: WorkflowCoordinatorResult = { state: 'succeeded' };
    const coordinateWorkflowRun = vi.fn(async () => coordinatedOutcome);
    const recoverWorkflowRuns = vi.fn(async () => {});
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      credentials: { token, encryption: null },
      api: {
        machineSyncClient: vi.fn(() => ({
          enqueueSessionPendingByMachine: vi.fn(),
          dispatchSessionServerStart: vi.fn(),
        })),
      } as never,

      getServerFeaturesSnapshot: featureStore.getSnapshot,
      createWorkflowRunCoordinatorForMachine: vi.fn(() => coordinateWorkflowRun),
      createWorkflowRecoveryForMachine: vi.fn(() => recoverWorkflowRuns),
    }));
    automationWorkerMocks.startAutomationWorker.mockReturnValueOnce({
      stop: vi.fn(), catchUp: async () => {}, refreshAssignments: vi.fn(), pause: vi.fn(), resume: vi.fn(), handleServerUpdate: vi.fn(),
    });

    await runtime.createConnectedApiMachine({ id: 'machine_1' } as never);
    await runtime.startAutomationWorkerForMachine('machine_1');
    const workerParams = automationWorkerMocks.startAutomationWorker.mock.calls.at(-1)![0] as Parameters<typeof startAutomationWorker>[0];
    const coordinate = workerParams.coordinateWorkflowRun;
    expect(coordinate).toBeDefined();
    admitWorkflowRequester();
    await runtime.recoverWorkflowRuns?.('reconnect');
    expect(recoverWorkflowRuns).toHaveBeenCalledOnce();
    await featureStore.refresh();
    expect(isWorkflowRuntimeEnabled({}, featureStore.getSnapshot())).toBe(false);
    await expect(coordinate?.({ runId: 'run_1' } as never, { kind: 'installed', credentials: workerParams.credentials }))
      .resolves.toEqual(coordinatedOutcome);
    await runtime.recoverWorkflowRuns?.('reconnect');
    expect(coordinateWorkflowRun).toHaveBeenCalledOnce();
    expect(recoverWorkflowRuns).toHaveBeenCalledTimes(2);
  });

  it('wires the production peer-mediation live-stream capture adapter into machine bootstrap config', () => {
    const cancelConnectedServiceRuntimeAuthRecovery = vi.fn();
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      cancelConnectedServiceRuntimeAuthRecovery,
    }));

    expect(runtime.peerMediationMachineRpc?.stream?.captureAdapter).toEqual({
      start: expect.any(Function),
    });
    expect(runtime.cancelConnectedServiceRuntimeAuthRecovery).toBe(cancelConnectedServiceRuntimeAuthRecovery);
  });

  it('uses the shared PMS capture registry for relayed live-stream capture sources', async () => {
    const registry = createMachineLiveStreamCaptureRegistry();
    const offeredFrames: MachineLiveStreamFrameV1[] = [];
    const sourceAdapter: MachineLiveStreamCaptureAdapter = {
      start: async (input) => {
        input.offerFrame({
          v: 1,
          streamId: input.streamId,
          sequence: 1,
          timestampMs: 1_000,
          payloadKind: 'image_keyframe',
          payloadEncoding: 'binary_base64',
          payloadBase64: 'AQID',
          payloadSizeBytes: 3,
        });
        return { ok: true, session: { stop: () => undefined } };
      },
    };
    registry.register({
      sourceId: 'ios-simulator:A1B2-C3D4:screen',
      streamFamily: 'ios-simulator:A1B2-C3D4:screen',
      adapter: sourceAdapter,
      capabilities: {
        v: 1,
        sourceId: 'ios-simulator:A1B2-C3D4:screen',
        sourceKind: 'simulator',
        supportedCodecs: ['image.mjpeg'],
        maxFramesPerSecond: 30,
        inputMode: 'exclusive',
        sidebands: ['capture_health'],
        health: { status: 'available' },
      },
    });

    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({
      liveStreamCaptureRegistry: registry,
    }));
    const captureAdapter = runtime.peerMediationMachineRpc?.stream?.captureAdapter;
    expect(captureAdapter).toBeDefined();
    if (!captureAdapter) throw new Error('expected live-stream capture adapter');

    const result = await captureAdapter.start({
      streamId: 'stream_1',
      streamFamily: 'ios-simulator:A1B2-C3D4:screen',
      sourceMachineId: 'machine_source',
      targetMachineId: 'machine_target',
      caps: {
        maxBitrateBps: 64_000,
        maxFramesPerSecond: 12,
        maxFrameBytes: 8_192,
        maxDurationMs: 60_000,
        maxTotalBytes: 128_000,
      },
      startRequest: {
        v: 1,
        streamId: 'stream_1',
        streamFamily: 'ios-simulator:A1B2-C3D4:screen',
        routeKind: 'server_relay',
        sourceMachineId: 'machine_source',
        targetMachineId: 'machine_target',
        maxBitrateBps: 64_000,
        maxFramesPerSecond: 12,
        maxFrameBytes: 8_192,
        maxDurationMs: 60_000,
        maxTotalBytes: 128_000,
      },
      startedAtMs: 1_000,
      expiresAtMs: 61_000,
      nowMs: () => 1_000,
      offerFrame: (frame) => {
        offeredFrames.push(frame);
        return { ok: true };
      },
      applyControl: () => ({ ok: true }),
      emitReceipt: () => undefined,
    });

    expect(result).toMatchObject({ ok: true });
    expect(offeredFrames.map((frame) => frame.sequence)).toEqual([1]);
  });

  it('carries admitted Browser input policy through the production bootstrap adapter into the relay', async () => {
    const registry = createMachineLiveStreamCaptureRegistry();
    let receivedText = '';
    registry.register({ sourceId: 'browser-source', streamFamily: 'browser.streamed',
      capabilities: { v: 1, sourceId: 'browser-source', sourceKind: 'browser', supportedCodecs: ['image.mjpeg'],
        inputMode: 'shared', sidebands: [], health: { status: 'available' } },
      adapter: { start: async () => ({ ok: true, session: { stop: () => undefined,
        applySidebandControl: control => { if (control.kind === 'keyboard_text') receivedText += control.text; return { ok: true }; },
      } }) },
    });
    const runtime = createDaemonMachineBootstrapRuntime(createBaseRuntimeParams({ liveStreamCaptureRegistry: registry }));
    const relay = createMachineLiveStreamRelayTerminator({ machineId: 'machine_source',
      captureAdapter: runtime.peerMediationMachineRpc?.stream?.captureAdapter, nowMs: () => 1_000, emitEnvelope: () => undefined });
    try {
      expect(await relay.start({ v: 1, streamId: 'stream', streamFamily: 'browser.streamed', sourceId: 'browser-source',
        sourceMachineId: 'machine_source', targetMachineId: 'machine_target', routeKind: 'server_relay',
        authorization: { payload: { v: 1, grantId: 'grant', accountId: 'account', flowKind: 'live_stream',
          routeKind: 'server_relay', sourceMachineId: 'machine_source', targetMachineId: 'machine_target', streamId: 'stream',
          streamFamily: 'browser.streamed', sourceId: 'browser-source', iat: 1_000, exp: 61_000,
          aud: 'happier-live-stream-relay-authorization' }, signature: { keyId: 'key', alg: 'ml-dsa-65', valueBase64Url: 'AQID' } },
      }, 'present_user')).toEqual({ ok: true, streamId: 'stream' });
      expect(relay.applyControl({ v: 1, sourceMachineId: 'machine_source', targetMachineId: 'machine_target',
        message: { kind: 'sideband_control', control: { v: 1, streamId: 'stream', sourceId: 'browser-source',
          eventId: 'typing', kind: 'keyboard_text', text: 'HUMAN' } },
      })).toEqual({ ok: true });
      expect(receivedText).toBe('HUMAN');
    } finally { await relay.dispose(); }
  });
});
