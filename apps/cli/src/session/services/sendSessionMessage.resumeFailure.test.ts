import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { installationRecipientAnswerFixture, installationRecipientFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AxiosError } from 'axios';
import '../../../../ui/sources/dev/vitestSetup';

import { sendSessionMessage, waitForSessionInputResult } from './sendSessionMessage';
import { projectDaemonSpawnUnavailable, projectSpawnValidationFailure, type SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { createSpawnNewSessionLifecycleActionHandler } from '@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler';
import { createSessionStartupProjectSpawn } from '@/session/actions/lifecycle/sessionStartupProjectOperation';
import { buildTrustedHostSessionInputAdmissionV1, derivePluginSessionInputLocalIdV1, deriveWorkflowSessionInputLocalIdV2, SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionPendingEnqueueByMachineRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingMachineAdmissionV1';
import { SessionMessageContentSchema } from '@/api/types';
import { buildSessionStopHoldV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createSocketTransportAdapter, markRpcRequestDisposition, socketRpcCodec } from '@happier-dev/sync-client';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createWorkflowCoordinator } from '@/daemon/workflows/coordinator';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createInMemoryWorkflowCoordinatorStore } from '@/daemon/workflows/workflowCoordinator.testkit';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createProductionWorkflowSessionStepExecutor } from '@/daemon/workflows/sessionStepExecutor';
import { classifyWorkflowSessionInputResult, enqueueWorkflowSessionInput, observeWorkflowSessionInputResult } from '@/daemon/workflows/stepExecution';
import { handleActionsCommand } from '@/cli/commands/actions';
import { handleSessionCommand } from '@/cli/commands/session/handleSessionCommand';
import { classifyActionCliResult, loadActionCliPresentation } from '@/cli/actions/commandPresentation';
import { findCompiledActionCliCommandAsync } from '@/cli/actions/compiledCommands';
import { buildConnectedServiceCredentialRefreshSpawnErrorResult } from '@/daemon/connectedServices/diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult';
import { ConnectedServiceSpawnCredentialRefreshError } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { projectPendingDeliveryFailureCauseV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { captureConsoleText, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionHttpError';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequesterAccountContextV1, projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { AUTHORITY_CEILING_HEADER_V1, resolveInvocationAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { executeExternalAction } from '@/daemon/externalActions/executeExternalAction';
import { createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import tweetnacl from 'tweetnacl';
import { createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import * as installationStore from '@/daemon/identity/store';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const sockets = vi.hoisted(() => ({ connect: vi.fn(), refuseMachineRpc: false }));
const machine = vi.hoisted(() => ({ resume: null as null | { type: 'error'; errorCode: string; errorMessage: string } }));
vi.mock('@/session/transport/rpc/machineRpc', async importOriginal => {
  const actual = await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>();
  return { ...actual, callMachineRpc: (request: Parameters<typeof actual.callMachineRpc>[0]) => {
    if (machine.resume && request.method === RPC_METHODS.SPAWN_HAPPY_SESSION) return Promise.resolve(machine.resume);
    return actual.callMachineRpc(request);
  } };
});
vi.mock('@/api/client/credentialAxios', async importOriginal => {
  const { answerAccountEncryptionCurrentness } = await import('@/testkit/http/accountEncryptionCurrentnessHome');
  return answerAccountEncryptionCurrentness(await importOriginal<typeof import('@/api/client/credentialAxios')>(),
    async url => (await http.get(url)).data);
});
// HTTP and Machine RPC are external boundaries; admission and resume logic stay real.
vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  const { answerOtherComputerSignIn } = await import('@/testkit/http/otherComputerSignIn');
  return { ...actual, default: { ...actual.default, ...http,
    post: (url: string, body: unknown, config?: Readonly<{ headers?: unknown }>) => answerOtherComputerSignIn(url, body, config) ?? http.post(url, body, config) } };
});
vi.mock('@/configuration', async importOriginal => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return { ...actual, configuration: { ...actual.configuration,
  serverUrl: 'https://home.example', apiServerUrl: 'https://home.example', sessionControlHttpTimeoutMs: 1000,
  clientEncryptionRequirement: 'follow_account',
  } };
});
vi.mock('@/api/session/sockets', async importOriginal => {
  const actual = await importOriginal<typeof import('@/api/session/sockets')>();
  return { ...actual, createSessionScopedSocketConnection: sockets.connect,
    createUserScopedSocketConnection: (...args: Parameters<typeof actual.createUserScopedSocketConnection>) => {
      if (sockets.refuseMachineRpc) throw Object.assign(new Error('Forbidden'), { code: 'RPC_FORBIDDEN' });
      return actual.createUserScopedSocketConnection(...args);
    },
  };
});

const sessionId = 'c123456789012345678901234';
let receiverActive = false;
let receiverArchivedAt: number | null = null;
let receiverMetadata: Record<string, unknown> = {};
let receiverMuteScopes: unknown[] = [];
let muteReadAvailable = true;
const senderSessionId = 'c223456789012345678901234';
const protectedSender = {
  provenance: { v: 1, kind: 'happierSession', sourceSessionId: senderSessionId, via: 'action', callerDepth: 1 },
  request: { v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: { requestedPermissionCeiling: 'default' }, sourceSession: {
    sourceSessionId: senderSessionId, sourceTurnId: 'source-turn', sourceInputId: 'source-input', via: 'action',
  } },
} as const;

beforeEach(() => {
  receiverActive = false;
  receiverArchivedAt = null;
  receiverMetadata = {};
  receiverMuteScopes = [];
  muteReadAvailable = true;
  sockets.refuseMachineRpc = false;
  machine.resume = null;
  sockets.connect.mockReset();
  http.get.mockReset();
  http.post.mockReset();
  http.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
    if (url.endsWith(`/v2/sessions/${sessionId}/delivery-mutes`)) return {
      status: muteReadAvailable ? 200 : 503, data: { scopes: receiverMuteScopes },
    };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: {
      id: sessionId, seq: 1, createdAt: 1, updatedAt: 2, active: receiverActive, activeAt: 1, archivedAt: receiverArchivedAt,
      latestTurnStatus: receiverActive ? 'in_progress' : 'completed',
      pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
      encryptionMode: 'plain', metadataVersion: 0, agentState: null, agentStateVersion: 0,
      pendingCount: 0, pendingVersion: 0, share: null, dataEncryptionKey: null,
      metadata: JSON.stringify({ machineId: 'machine-1', path: '/repo', claudeSessionId: 'native-1',
        runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} }, ...receiverMetadata }),
    } } };
    if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: { id: 'machine-1', kind: 'persistent',
      active: true, revokedAt: null, replacedByMachineId: null, storageMode: 'plain' } } };
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  http.post.mockImplementation(async (url: string) => {
    if (url.endsWith(`/v2/sessions/${sessionId}/pending`)) return { status: 200, data: {
      didWrite: true, terminal: false, suppressed: false,
    } };
    if (url.endsWith('/discard')) return { status: 200, data: { ok: true } };
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
});

it.each(['accepted', 'refused', 'automation'] as const)('handles a send to an archived Session (%s)', async scenario => {
  receiverArchivedAt = 3;
  const effects: string[] = [];
  const previousPost = http.post.getMockImplementation();
  http.post.mockImplementation(async (url: string, body: unknown) => {
    if (url.endsWith('/unarchive')) {
      effects.push('unarchive');
      if (scenario === 'refused') return { status: 404, data: { error: 'Session not found' } };
      receiverArchivedAt = null;
      return { status: 200, data: { success: true, archivedAt: null } };
    }
    if (url.endsWith('/pending')) {
      effects.push('pending');
      expect(receiverArchivedAt).toBeNull();
    }
    return previousPost?.(url, body);
  });
  const result = sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId, message: 'Keep going',
    wait: false, timeoutMs: 1000, explicitMessageSend: true, resumeInactiveSession: false,
    requestedAction: { v: 1, kind: 'enqueue' },
    executionAuthority: scenario === 'automation' ? 'account_automation' : 'present_user',
  });
  if (scenario === 'refused') {
    await expect(result).rejects.toMatchObject({ errorCode: 'session_not_found', error: 'Session not found' });
  } else {
    await expect(result).resolves.toMatchObject(scenario === 'accepted' ? { ok: true, sessionId }
      : { ok: false, code: 'session_archived' });
  }
  expect(effects).toEqual(scenario === 'accepted' ? ['unarchive', 'pending'] : scenario === 'refused' ? ['unarchive'] : []);
});

it('accepts the Discussion original into Machine Pending before reusing the hosting daemon local resume owner', async () => {
  const discussionAddressing = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: sessionId };
  let accepted = false;
  const machineAdmissionTransport = vi.fn(async () => {
    accepted = true;
    return { status: 'accepted' as const, localId: 'discussion-original' };
  });
  // Process launch is the boundary. Receiver/Stop and snapshot reconstruction
  // are still the incumbent requestInactiveSessionResume implementation.
  const spawnSession = vi.fn(async (_options: SpawnSessionOptions) => {
    expect(accepted).toBe(true);
    return { type: 'success' as const, sessionId };
  });
  expect(await sendSessionMessage({ credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'Answer the question', localId: 'discussion-original', wait: false, timeoutMs: 1000,
    executionAuthority: 'account_automation', resumeInactiveSession: true,
    inputAdmission: { provenance: { v: 1, kind: 'host', producer: 'sessionAction' }, request: {
      v: 1, producer: 'sessionAction', caller: { kind: 'host' }, permission: {},
      discussionAddressing, replyIntent: { mode: 'return' },
    } }, machineAdmissionTransport, spawnSession,
  })).toMatchObject({ ok: true, admissionResult: { status: 'accepted', localId: 'discussion-original' } });
  expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({ existingSessionId: sessionId }));
  expect(spawnSession.mock.calls[0]?.[0]).not.toHaveProperty('executionAuthorization');
});

describe('a message send after Stop', () => {
  const heldStop = () => {
    const hold = buildSessionStopHoldV1({ rawSession: { id: sessionId }, stopIntent: 'explicit_stop',
      executionAuthority: 'present_user', requestId: 'person-stop', requestedAtMs: 1 });
    if (hold.kind !== 'hold') throw new Error('Expected an explicit person Stop');
    receiverMetadata = { sessionExplicitStopV1: hold.stop };
    return hold.stop;
  };
  const transport = () => vi.fn(async (_method: string, _request: unknown) => ({ type: 'success', sessionId }));

  // 'another' computer was installed by somebody else; the person works on it through a Team or a share.
  it.each([
    { origin: 'person', surface: 'voice', computer: 'own', stoppedBy: 'person' },
    { origin: 'disabled', surface: 'voice', computer: 'own', stoppedBy: 'person' },
    { origin: 'person', surface: 'ui', computer: 'another', stoppedBy: 'person' },
    { origin: 'person', surface: 'voice', computer: 'another', stoppedBy: 'person' },
    { origin: 'person', surface: 'voice', computer: 'another', stoppedBy: 'manager' },
    { origin: 'disabled', surface: 'voice', computer: 'another', stoppedBy: 'person' },
    { origin: 'disabled', surface: 'voice', computer: 'another', stoppedBy: 'manager' },
    { origin: 'noAccess', surface: 'voice', computer: 'another', stoppedBy: 'person' },
  ] as const)('preserves $origin $surface authority on $computer computer after a $stoppedBy Stop across the signed Account relay', async ({ origin, surface, computer, stoppedBy }) => {
    const stop = heldStop();
    if (stoppedBy === 'manager') receiverMetadata.sessionExplicitStopV1 = { ...stop, managerSessionId: 'manager-session' };
    const currentnessChannel = await createRequesterCurrentnessSocketHarness({ preserveScopedRpcOrigin: true });
    onTestFinished(() => currentnessChannel.close());
    const accountId = 'speaker';
    const custodianAccountId = computer === 'another' ? 'manager' : accountId;
    const tokenBody = Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url');
    const credentials = { token: `header.${tokenBody}.signature`, credentialProvenance: 'stored_session' as const, encryption: null };
    const installation = installationKeyPairFixture(new Uint8Array(32).fill(22));
    const { machineId, installationId, serverId, serverIdentityId, serverHttpBaseUrl } = {
      machineId: 'machine-1', installationId: 'installation-1', serverId: 'profile',
      serverIdentityId: 'srv_home', serverHttpBaseUrl: 'https://home.example',
    };
    const fetchFeatures = vi.spyOn(globalThis, 'fetch').mockImplementation(async request => {
      const url = String(request);
      if (!url.endsWith('/v1/features') && !url.endsWith('/v1/features/authenticated')) {
        throw new Error(`Unexpected fetch request: ${url}`);
      }
      return Response.json({ features: { workflows: { enabled: false } }, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId } } });
    });
    onTestFinished(() => { fetchFeatures.mockRestore(); });
    const target = { kind: 'machine' as const, machineId };
    const actionId = SESSION_MESSAGE_SEND_ACTION_ID_V1;
    const envelope = { v: 1 as const, requestId: 'spoken-send', target,
      input: { sessionId, message: 'Pick this back up', localId: 'spoken-send', reply: 'none' } };
    const authentication = { kind: 'account' as const, tokenEpoch: 0 };
    const authority = resolveInvocationAuthority({ credential: 'account', surface,
      voiceCanApproveRequests: origin !== 'disabled' });
    const invocation = projectExternalActionRequesterInvocationV1({ actionId, authentication, target,
      account: { accountId, serverId: serverIdentityId }, context: { actionCaller: { kind: 'host' }, surface, authority },
      requesterPolicy: { requestId: envelope.requestId, input: envelope.input, settings: ActionsSettingsV1Schema.parse({ v: 1 }), settingsVersion: 1 },
    });
    if (!invocation || 'ok' in invocation) throw new Error('Voice invocation was refused before relay');
    const authorization = sealExternalActionRequesterAccountContextV1({
      authorization: { v: 1, token: 'home-proof', binding: { accountId, custodianAccountId, authentication,
        accountEncryptionMode: 'plain', serverIdentityId, machineId, installationId, actionId, requestId: envelope.requestId,
        target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } },
      credentials: { token: credentials.token }, invocation,
      purpose: { kind: 'external_action' }, ...installationRecipientFixture(installation), randomBytes: tweetnacl.randomBytes,
    });
    const readSession = http.get.getMockImplementation();
    http.get.mockImplementation(async (url: string) => {
      if (origin === 'noAccess' && url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 404, data: { error: 'Session not found' } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      if (url.endsWith(`/v1/machines/${machineId}`)) return { status: 200, data: { machine: {
        id: machineId, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        seq: 1, active: true, activeAt: 1, createdAt: 1, updatedAt: 1,
        access: { custodian: { accountId: custodianAccountId, displayName: 'Manager' },
          role: computer === 'another' ? 'use' : 'manage', resourceMode: 'plain', accessState: 'ready' },
      } } };
      return readSession?.(url);
    });
    const resume = transport();
    const acceptPending = vi.fn(async (request: { localId: string }) => ({
      status: 'accepted' as const, localId: request.localId,
    }));
    const post = http.post.getMockImplementation();
    http.post.mockImplementation(async (url: string, body: unknown) => {
      if (url.endsWith(`/v1/actions/${actionId}/execution-authorization/verify`)) return { status: 200, data: { ok: true } };
      return post?.(url, body);
    });
    const result = await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId, envelope, executionAuthorization: authorization,
      principal: { accountId, authority: 'present_user', authentication }, currentMachineId: machineId,
      currentAccountId: custodianAccountId, currentServerId: serverId, currentServerHttpBaseUrl: serverHttpBaseUrl,
      currentInstallationId: installationId, externalActionMachineRequestPrivateKey: installation.secretKey,
      verifyExecutionAuthorization: async () => true,
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials }),
      executor: createCliActionExecutorFromCredentials({ credentials }),
      prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({
        authorization: request.authorization, purpose: { kind: 'external_action' }, machineId, installationId,
        installationPrivateKey: installation.secretKey, serverId, serverIdentityId, serverHttpBaseUrl,
        ...(computer === 'another' ? {} : { ownCredentials: credentials, resolveAuthenticatedOwnAccountId: async () => accountId }),
        isCurrent: async () => true,
        createExecutor: admitted => createCliActionExecutorFromCredentials({ credentials: admitted.credentials,
          serverId, serverIdentityId, serverApiUrl: serverHttpBaseUrl, machineId,
          externalActionMachineRequestPrivateKey: installation.secretKey, externalActionMachineInstallationId: installationId,
          machineActionDirectTargetTransport: { machineId, invoke: resume }, machineAdmissionTransport: acceptPending,
        }),
      }),
    });
    const observed = JSON.stringify(result.kind === 'response' ? result.response : result);
    if (origin === 'noAccess') {
      expect(observed).toContain('"errorCode":"target_unavailable"');
      expect(acceptPending).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();
    } else if (origin === 'person') {
      expect(result, observed).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: { status: 'accepted' } } } });
      expect(resume).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        executionAuthorization: { provenance: 'user_request', requestId: 'spoken-send' },
      }), expect.anything());
    } else {
      expect(result, observed).toMatchObject({ kind: 'response', response: { execution: { ok: true,
        result: { status: 'held', localId: 'spoken-send', failureCause: { errorCode: stoppedBy === 'manager' ? 'held_by_manager' : 'held_by_person' } } } } });
      expect(acceptPending).toHaveBeenCalledWith(expect.objectContaining({ requestedAction: { v: 1, kind: 'enqueue' } }), expect.anything());
      expect(resume).not.toHaveBeenCalled();
    }
  });

  it('refuses a Send before writing Pending when a foreign host requires a separate Resume', async () => {
    heldStop();
    const readSession = http.get.getMockImplementation();
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: {
        id: 'machine-1', managedMachineRef: null, metadata: null, metadataVersion: 0,
        daemonState: null, daemonStateVersion: 0, seq: 1, active: true, activeAt: 1, createdAt: 1, updatedAt: 1,
        access: { custodian: { accountId: 'custodian', displayName: 'Custodian' }, role: 'use',
          resourceMode: 'plain', accessState: 'ready' },
      } } };
      return readSession?.(url);
    });
    const account = Buffer.from(JSON.stringify({ sub: 'member', session: 'paired-terminal' })).toString('base64url');
    const credentials = { token: `header.${account}.signature`, credentialProvenance: 'stored_session' as const, encryption: null };
    const result = await sendSessionMessage({
      credentials, idOrPrefix: sessionId, message: 'Pick this back up', localId: 'member-after-stop',
      wait: false, timeoutMs: 1000, explicitMessageSend: true, executionAuthority: 'present_user',
      inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'),
    });
    expect(http.post).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, code: 'admission_rejected',
      admissionResult: { status: 'rejected', code: 'session_input_target_unavailable' } });
  });

  // The person's own Send lifts their Stop wherever the Session runs, from the App or from their terminal.
  it.each([
    ...(['physical Stop', 'person Stop', 'denied Resume', 'managed guest after Start', 'managed guest while stopped', 'owned managed guest after Start', 'archived Session', 'archive refusal', 'refused start', 'person Stop, then Open'] as const)
      .map(scenario => ({ signIn: 'terminal' as const, scenario })),
    ...(['physical Stop', 'person Stop', 'denied Resume', 'refused start', 'person Stop, then Open'] as const).map(scenario => ({ signIn: 'account' as const, scenario })),
  ])('routes a $signIn sign-in Send through Home and the Session Resume Action after $scenario', async ({ signIn, scenario }) => {
      const providerError = createProviderErrorV1('provider_not_enabled_on_machine', {
        connectionId: 'connection-1', machineId: 'machine-1',
      });
      const errorDetail = { kind: 'provider_error', providerError } as const;
      const opens = scenario === 'person Stop, then Open';
      if (opens || scenario === 'person Stop' || scenario === 'refused start') heldStop();
      const archivedSend = scenario === 'archived Session' || scenario === 'archive refusal';
      if (archivedSend) receiverArchivedAt = 3;
      const own = archivedSend || scenario === 'owned managed guest after Start';
      const managed = own || scenario === 'managed guest after Start' || scenario === 'managed guest while stopped';
      const reachable = !archivedSend && scenario !== 'managed guest while stopped';
      const custodianAccountId = own ? 'member' : 'custodian';
      const role = own ? 'manage' : 'use';
      receiverMetadata.lifecycleState = 'stopped';
      const account = Buffer.from(JSON.stringify({ sub: 'member', tokenEpoch: 0,
        provenance: { v: 1, kind: signIn, authority: signIn === 'account' ? 'present_user' : 'account_automation' },
      })).toString('base64url');
      const credentials = { token: `header.${account}.signature`, credentialProvenance: 'stored_session' as const, encryption: null };
      const serverIdentityId = 'srv_member_home';
      const key = installationKeyPairFixture();
      const readSession = http.get.getMockImplementation();
      http.get.mockImplementation(async (url: string) => {
        if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: createSessionRecordFixture({
          id: sessionId, encryptionMode: 'plain', share: null, active: false, machineId: 'machine-1', archivedAt: receiverArchivedAt,
          metadata: JSON.stringify({ machineId: 'machine-1', path: '/repo', claudeSessionId: 'native-1',
            runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} }, ...receiverMetadata }),
        }) } };
        if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: {
          id: 'machine-1', kind: 'persistent',
          managedMachineRef: managed ? { homeId: serverIdentityId, managedId: 'lima-guest' } : null,
          ...(managed ? { managedInputRuntime: { nativeReady: reachable, wakeState: null, asleepWake: 'off' } } : {}),
          metadata: null, metadataVersion: 0,
          daemonState: null, daemonStateVersion: 0, seq: 1, active: reachable, activeAt: Date.now(), createdAt: 1, updatedAt: 1,
          revokedAt: null, replacedByMachineId: null, installationId: 'installation-1',
          installationPublicKey: Buffer.from(key.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(key.publicKey).toString('base64url'),
          storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          access: { custodian: { accountId: custodianAccountId, displayName: 'Custodian' }, role,
            resourceMode: 'plain', accessState: 'ready' },
        } } };
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
        return readSession?.(url);
      });
      const pending = http.post.getMockImplementation();
      const effects: string[] = [];
      const ceilings: unknown[] = [];
      let pendingInput: unknown;
      http.post.mockImplementation(async (url: string, body: unknown, config?: { headers?: Record<string, unknown> }) => {
        if (url.endsWith('/unarchive')) {
          effects.push('unarchive');
          if (scenario === 'archive refusal') return { status: 403, data: { error: 'Forbidden' } };
          receiverArchivedAt = null;
          return { status: 200, data: { success: true, archivedAt: null } };
        }
        if (url.endsWith('/session.open/execution-authorization')) {
          effects.push('resume admission');
          ceilings.push(config?.headers?.[AUTHORITY_CEILING_HEADER_V1]);
          const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
          if (scenario === 'denied Resume') {
            const refusal = projectExternalActionHttpError('target_unavailable');
            return { status: refusal.statusCode, data: refusal.payload };
          }
          return { status: 200, data: { v: 1, token: 'signed-resume',
            installationRecipient: installationRecipientAnswerFixture(key, 'installation-1'), binding: { accountId: 'member', custodianAccountId, accountEncryptionMode: 'plain', admittedMachineRole: role,
              authentication: { kind: signIn, tokenEpoch: 0 }, serverIdentityId, machineId: 'machine-1',
              installationId: 'installation-1', actionId: 'session.open', requestId: envelope.requestId, target: envelope.target,
              requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) },
          } };
        }
        if (url.endsWith('/session.open')) {
          const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
          // A typed Open names no Home; the signed binding below does.
          expect(envelope).toMatchObject({ v: 1, input: { sessionId, intent: 'resume', ...(opens ? {} : { serverId: serverIdentityId }) } });
          if (!own) {
            expect(openExternalActionRequesterAccountContextV1({ authorization: executionAuthorization!,
              purpose: { kind: 'external_action' }, machineId: 'machine-1', installationId: 'installation-1',
              serverIdentityId, installationXWing: installationXWingFixture(key.secretKey), includeInvocation: true })).toMatchObject({
                credentials: { token: createOtherComputerSignInToken('member', 'machine-1') },
              });
          }
          effects.push('resume dispatch');
          if (scenario === 'refused start') return { status: 200, data: { v: 1, actionId: 'session.open', requestId: envelope.requestId,
            execution: { ok: false, errorCode: providerError.code, error: providerError.code, details: { errorDetail } } } };
          return { status: 200, data: { v: 1, actionId: 'session.open', requestId: envelope.requestId,
            execution: { ok: true, result: { status: 'opened', sessionId, serverId: serverIdentityId } } } };
        }
        if (url.endsWith('/pending')) {
          effects.push('pending');
          pendingInput = body;
        }
        if (url.endsWith('/discard')) {
          effects.push('withdrawn');
          return { status: 200, data: { ok: true } };
        }
        return pending?.(url);
      });
      if (managed) {
        // Bare Machine RPC can refuse the terminal's automatic spawn. Home
        // still receives Account Pending and can admit the installed Action.
        sockets.refuseMachineRpc = true;
      }
      const priorExit = process.exitCode;
      const stdout = captureStdoutJsonOutput();
      const fetchFeatures = vi.spyOn(globalThis, 'fetch').mockImplementation(async request => {
        const url = String(request);
        if (!url.endsWith('/v1/features') && !url.endsWith('/v1/features/authenticated')) {
          throw new Error(`Unexpected fetch request: ${url}`);
        }
        return Response.json({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId } } });
      });
      try {
        if (managed) {
          await handleSessionCommand(['send', sessionId, 'Pick this back up', '--json'], {
            readCredentialsFn: async () => credentials,
          });
          const result = stdout.json();
          if (scenario === 'archive refusal') {
            expect(result, JSON.stringify({ result, effects })).toMatchObject({ ok: false, error: { code: 'access_denied' } });
            expect(effects).toEqual(['unarchive']);
            return;
          }
          expect(result, JSON.stringify({ result, effects })).toMatchObject({ ok: true, kind: 'session_send', data: { sessionId } });
          expect(effects).toEqual(archivedSend ? ['unarchive', 'pending']
            : reachable ? ['resume admission', 'pending', 'resume dispatch'] : ['pending']);
          expect(pendingInput).toMatchObject({
            targetMachineId: 'machine-1', requestedAction: { kind: 'steer_if_active' }, resumeWhenAvailable: true,
          });
          return;
        }
        await handleActionsCommand([
          'invoke', ...(opens ? ['session.open', '--input-json', JSON.stringify({ sessionId, intent: 'resume' })]
            : ['session.message.send', '--input-json', JSON.stringify({ sessionId, message: 'Pick this back up' })]), '--json',
        ], {
          readCredentialsFn: async () => credentials,
          createExecutorFn: options => createCliActionExecutorFromCredentials({ ...options, serverIdentityId,
            actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) },
          }),
        });
        if (opens) {
          const opened = stdout.json();
          expect(opened, JSON.stringify({ opened, effects })).toMatchObject({ ok: true, data: { status: 'opened' } });
          expect(effects).toEqual(['resume admission', 'resume dispatch']);
          expect(ceilings).toEqual([undefined]);
          return;
        }
        // Lifting the person's own Stop names them to Home; a terminal's other Resumes keep their floor.
        expect(ceilings).toEqual([signIn === 'account' || scenario === 'person Stop' || scenario === 'refused start'
          ? undefined : 'account_automation']);
        expect(effects).toEqual(scenario === 'denied Resume' ? ['resume admission']
          : ['resume admission', 'pending', 'resume dispatch', ...(scenario === 'refused start' ? ['withdrawn'] : [])]);
        // The sender always hears when the Session can't start, and why.
        expect(stdout.json()).toMatchObject(scenario === 'denied Resume' ? { ok: false, error: { code: 'session_input_target_unavailable',
            message: expect.stringContaining('could not be started'),
            details: { status: 'rejected', failureCause: { errorCode: 'target_unavailable' } } } }
          : scenario === 'refused start' ? { ok: false, error: { code: 'resume_failed',
            message: expect.stringMatching(/happier providers enable connection-1 --machine machine-1.*Re-queue.*Not sent/u),
            details: { status: 'failed', errorDetail } } }
          : { ok: true, data: { status: 'accepted' } });
      } finally {
        fetchFeatures.mockRestore();
        stdout.restore();
        process.exitCode = priorExit;
      }
    },
  );

  it.each(['account', 'managed_account', 'cli'] as const)('present-person %s Send resumes through the Resume authority once', async source => {
    const stop = heldStop();
    const machineResumeTransport = transport();
    if (source === 'managed_account') {
      http.post.mockResolvedValueOnce({ status: 200, data: { didWrite: true, managedActivationLocalId: 'send-1' } });
    }
    expect(await sendSessionMessage({ credentials: { token: 'account-token', encryption: null },
      idOrPrefix: sessionId, message: 'Pick this back up', localId: 'send-1', wait: false, timeoutMs: 1000,
      explicitMessageSend: true, executionAuthority: 'present_user', machineResumeTransport,
      ...(source === 'cli' ? { inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli') } : {}),
    })).toMatchObject({ ok: true, localId: 'send-1' });
    expect(machineResumeTransport).toHaveBeenCalledOnce();
    expect(machineResumeTransport.mock.calls[0]?.[1]).toMatchObject({
      executionAuthorization: { provenance: 'user_request', requestId: 'send-1' } });
    // Only the launch owner clears the hold, after an exact successful resume.
    expect(receiverMetadata.sessionExplicitStopV1).toEqual(stop);
  });

  it('carries the admitted person through the local RPC of a stopped Send', async () => {
    heldStop();
    const credentials = { token: 'account-token', encryption: null };
    const receivingLifecycle = createSpawnNewSessionLifecycleActionHandler({
      stopSession: async () => true,
      awaitAgentSessionOpen: async () => ({ status: 'opened', request: { kind: 'create', sessionId, cwd: '/repo' } }),
      spawnSession: async options => options.executionAuthorization?.provenance === 'user_request'
        ? { type: 'success', sessionId }
        : projectSpawnValidationFailure('held_by_person'),
    });
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: 'daemon-global',
      mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: async (_method, request, options) => {
        // The installed receiving wrapper always attaches requester attribution. Its
        // authority can only come from the private context on this exact invocation.
        return receivingLifecycle(request, {
          callerAuthority: options?.localActionContext?.authority,
          localActionContext: { requesterWorkAttributionV1: {
            serverId: 'home', accountId: 'requester', machineId: 'machine-1', installationId: 'installation',
          } },
        });
      } },
    });
    const result = await createActionExecutor(deps).execute('session.message.send', {
      sessionId, message: 'Pick this back up', localId: 'person-send', reply: 'none',
    }, { surface: 'ui', authority: 'present_user' });
    expect(result).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'person-send' } });
  });

  it.each(['outcomeUnknown', 'notSent'] as const)(
    'reports a stopped person Send truthfully when the Resume RPC times out (%s)', async disposition => {
      heldStop();
      const credentials = { token: 'account-token', encryption: null };
      const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: 'daemon-global',
        mode: 'plain', ctx: null,
        machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: async () => {
          expect(http.post.mock.calls.some(([url]) => url.endsWith('/pending'))).toBe(true);
          throw markRpcRequestDisposition(Object.assign(new Error('Machine RPC call timeout'), {
            code: 'MACHINE_RPC_TIMEOUT',
          }), disposition);
        } },
      });
      const result = await createActionExecutor(deps).execute('session.message.send', {
        sessionId, message: 'Pick this back up', localId: 'person-send', reply: 'none',
      }, { surface: 'cli', authority: 'present_user' });

      expect(result).toMatchObject(disposition === 'outcomeUnknown'
        ? { ok: true, result: { status: 'accepted', localId: 'person-send' } }
        : { ok: false, errorCode: 'timeout', failureCause: { phase: 'session.resume.spawn_rpc', httpStatus: null } });
    },
  );

  it('waits for the crashed Session to start after terminal Send has taken custody of the input', async () => {
    const localId = 'post-crash-send';
    const credentials = { token: 'account-token', encryption: null };
    const previousGet = http.get.getMockImplementation();
    http.get.mockImplementation(async (url: string) => {
      const response = await previousGet?.(url);
      if (!url.endsWith(`/v2/sessions/${sessionId}`)) return response;
      return { ...response, data: { session: { ...response?.data.session,
        latestTurnId: 'interrupted-turn', latestTurnStatus: 'failed',
        lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed',
          source: 'stream_error', code: 'session_host_lost', occurredAt: 2 },
      } } };
    });
    http.post.mockResolvedValueOnce({ status: 200, data: { didWrite: true, terminal: false,
      suppressed: false, pendingActivationLocalId: localId } });
    const resume = vi.spyOn(machineRpc, 'callMachineRpc').mockImplementationOnce(async ({ timeoutMs }) => {
      expect(http.post).toHaveBeenCalledWith(
        expect.stringContaining(`/v2/sessions/${sessionId}/pending`),
        expect.objectContaining({ localId, resumeWhenAvailable: true, requestedAction: { v: 1, kind: 'steer_if_active' } }),
        expect.anything(),
      );
      // The receiver takes 45 seconds to publish its host. The mocked Machine
      // transport applies the caller's deadline to that round trip.
      if (timeoutMs != null && timeoutMs < 45_000) {
        throw markRpcRequestDisposition(Object.assign(new Error('Machine RPC call timeout'), {
          code: 'MACHINE_RPC_TIMEOUT',
        }), 'outcomeUnknown');
      }
      return { type: 'success', sessionId };
    });
    onTestFinished(() => { resume.mockRestore(); });
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: 'daemon-global',
      mode: 'plain', ctx: null });
    const result = await createActionExecutor(deps).execute('session.message.send', {
      sessionId, message: 'Continue the interrupted Session', localId, reply: 'none',
    }, { surface: 'cli', authority: 'present_user' });

    expect(resume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ method: RPC_METHODS.SPAWN_HAPPY_SESSION }));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'accepted', localId } });
  });

  it('gives a stopped Session as long to start as the person waits for its answer', async () => {
    heldStop();
    const credentials = { token: 'account-token', encryption: null };
    const observer = new AbortController();
    const startTimeouts: (number | undefined)[] = [];
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: 'daemon-global',
      mode: 'plain', ctx: null,
      machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: async (_method, _request, options?: Readonly<{ signal?: AbortSignal; timeoutMs?: number | null }>) => {
        startTimeouts.push(options?.timeoutMs ?? undefined);
        observer.abort();
        return { type: 'success', sessionId };
      } },
    });
    await createActionExecutor(deps).execute('session.message.send', {
      sessionId, message: 'Pick this back up', localId: 'person-send', reply: 'wait', timeoutSeconds: 400,
    }, { surface: 'cli', authority: 'present_user', signal: observer.signal });
    expect(startTimeouts).toEqual([400_000]);
  });

  it.each([
    { stopped: true, reply: 'none' },
    { stopped: true, reply: 'wait' },
    { stopped: true, reply: 'return' },
    { stopped: false, reply: 'none' },
  ] as const)('settles an agent Send with reply=$reply, stopped=$stopped', async ({ stopped, reply }) => {
    if (stopped) heldStop();
    const localId = 'agent-send';
    const credentials = { token: 'account-token', encryption: null };
    const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId } as const));
    const observer = new AbortController();
    const machineResumeTransport = vi.fn(async (_method: string, _request: unknown) => {
      // If a stopped receiver wakes, end the test's observation at that boundary.
      if (stopped) observer.abort();
      return { type: 'success', sessionId };
    });
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: senderSessionId,
      mode: 'plain', ctx: null, getCurrentTurnWorkDepth: () => 0, getCurrentSessionWorkDepth: () => 0,
      sessionMessageReplyPublisher: { sessionId: senderSessionId,
        mutateSessionMessageReply: vi.fn(), publishSessionMessageReply: vi.fn() },
      machineAdmissionTransport,
      machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: machineResumeTransport },
    });
    const actionCaller = { kind: 'session', sessionId: senderSessionId, starterDepth: 0, turnDepth: 0 } as const;
    const result = await deps.sessionSendMessage({ context: { authority: 'account_automation', actionCaller },
      actionCaller, sessionId, localId, message: 'new instruction', reply, signal: observer.signal,
      requestedAction: { v: 1, kind: 'send_now' },
      sessionInputSource: { ...protectedSender.request.sourceSession,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } },
    });
    if (stopped) {
      expect.soft(machineResumeTransport).not.toHaveBeenCalled();
      expect(SessionMessageSendResultV1Schema.parse(result)).toMatchObject({ status: 'held', localId,
        code: 'session_input_target_unavailable', failureCause: { errorCode: 'held_by_person' } });
      expect(machineAdmissionTransport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        localId, requestedAction: { v: 1, kind: 'enqueue' },
      }), expect.anything());
      expect(sockets.connect).not.toHaveBeenCalled();
    } else {
      expect(result).toMatchObject({ status: 'accepted', localId });
      expect(machineResumeTransport).toHaveBeenCalledOnce();
      expect(machineResumeTransport.mock.calls[0]?.[1]).not.toHaveProperty('executionAuthorization');
    }
  });

  it('sends an agent wake for an inactive Session on another Machine to that Machine, never to a local launch', async () => {
    receiverMetadata = { machineId: 'machine-2' };
    // The receiving Machine cannot be reached: its refusal is the outcome, not a launch here.
    sockets.refuseMachineRpc = true;
    const localId = 'agent-cross-machine-send';
    const incumbentPost = http.post.getMockImplementation()!;
    http.post.mockImplementation(async (url: string, ...rest: unknown[]) => url.endsWith(`/pending/${localId}/delivery/block`)
      ? { status: 200, data: { ok: true } } : incumbentPost(url, ...rest));
    const credentials = { token: 'account-token', encryption: null };
    const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId } as const));
    const localLaunch = vi.fn(async (_method: string, _request: unknown) => ({ type: 'success', sessionId }));
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: senderSessionId,
      mode: 'plain', ctx: null, getCurrentTurnWorkDepth: () => 0, getCurrentSessionWorkDepth: () => 0,
      sessionMessageReplyPublisher: { sessionId: senderSessionId,
        mutateSessionMessageReply: vi.fn(), publishSessionMessageReply: vi.fn() },
      machineAdmissionTransport,
      machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: localLaunch },
    });
    const actionCaller = { kind: 'session', sessionId: senderSessionId, starterDepth: 0, turnDepth: 0 } as const;
    const result = await deps.sessionSendMessage({ context: { authority: 'account_automation', actionCaller },
      actionCaller, sessionId, localId, message: 'new instruction', reply: 'none',
      requestedAction: { v: 1, kind: 'send_now' },
      sessionInputSource: { ...protectedSender.request.sourceSession,
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' } },
    });
    expect(machineAdmissionTransport).toHaveBeenCalledOnce();
    expect(localLaunch).not.toHaveBeenCalled();
    // The other Machine's refusal settles the accepted input; the admission receipt stands.
    expect(http.post.mock.calls.filter(([url]) => String(url).endsWith('/delivery/block')).map(([, body]) => body))
      .toEqual([{ reason: 'session_input_target_unavailable' }]);
    expect(result).toMatchObject({ status: 'accepted', localId });
  });

  it.each(['confirmed', 'autonomous'] as const)('settles %s plugin Send after person Stop', async intent => {
    heldStop();
    const credentials = { token: 'account-token', encryption: null };
    const actionCaller = { kind: 'plugin', pluginId: 'acme.triage', contributionLocalId: 'send',
      occurrenceId: 'triage-send', sourceCustody: { kind: 'development', registeredRootId: 'registered-root' },
    } as const;
    const idempotencyKey = 'plugin-send';
    const localId = derivePluginSessionInputLocalIdV1({ caller: actionCaller, sessionId, idempotencyKey });
    const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId } as const));
    const machineResumeTransport = transport();
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId,
      mode: 'plain', ctx: null, machineAdmissionTransport,
      machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: machineResumeTransport },
    });
    const result = await deps.sessionSendMessage({
      context: { surface: 'plugin', authority: 'account_automation', actionCaller,
        ...(intent === 'confirmed' ? { presentUserSessionSend: sessionId } : {}) },
      actionCaller, callerSurface: 'plugin', sessionId, message: 'Continue this task', idempotencyKey,
      reply: 'none', requestedAction: { v: 1, kind: 'send_now' },
    });
    expect(machineAdmissionTransport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ localId }), expect.anything());
    if (intent === 'confirmed') {
      expect(result).toMatchObject({ status: 'accepted', localId });
      expect(machineResumeTransport).toHaveBeenCalledOnce();
      expect(machineResumeTransport.mock.calls[0]?.[1]).toMatchObject({ executionAuthorization: { provenance: 'user_request' } });
    } else {
      expect.soft(machineResumeTransport).not.toHaveBeenCalled();
      expect(SessionMessageSendResultV1Schema.parse(result)).toMatchObject({ status: 'held', localId,
        code: 'session_input_target_unavailable', failureCause: { errorCode: 'held_by_person' } });
    }
  });

  it.each(['pressed', 'autonomous'] as const)('names the person only on a %s plugin Send', async intent => {
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'person' })).toString('base64url')}.fixture`, encryption: null };
    const actionCaller = { kind: 'plugin', pluginId: 'happier.design', contributionLocalId: 'panel-card',
      occurrenceId: 'design-card', sourceCustody: { kind: 'development', registeredRootId: 'registered-root' } } as const;
    const admitted: unknown[] = [];
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId, serverIdentityId: 'home',
      mode: 'plain', ctx: null, machineAdmissionTransport: async request => {
        const content = SessionMessageContentSchema.parse(SessionPendingEnqueueByMachineRequestV1Schema.parse(request).content);
        if (content.t !== 'plain') throw new Error('Expected the plain Home fixture');
        admitted.push(content.v);
        return { status: 'accepted', localId: request.localId };
      },
      machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: transport() },
    });
    await deps.sessionSendMessage({
      context: { surface: 'plugin', authority: 'account_automation', actionCaller,
        ...(intent === 'pressed' ? { presentUserSessionSend: sessionId } : {}) },
      actionCaller, callerSurface: 'plugin', sessionId, message: 'Shorten this label', idempotencyKey: 'card-feedback',
      reply: 'none', requestedAction: { v: 1, kind: 'send_now' },
    });
    expect(admitted).toHaveLength(1);
    const cause = { actionRequestAttributionV1: { requester: { serverId: 'home', accountId: 'person' } } };
    if (intent === 'pressed') expect(admitted[0]).toMatchObject({ meta: { happierInputRequestV1: cause } });
    else expect(admitted[0]).not.toHaveProperty('meta.happierInputRequestV1.actionRequestAttributionV1');
  });

  it('retains a Workflow step input in Pending and returns the person hold', async () => {
    heldStop();
    const workflow = { purpose: 'invocation', runId: 'workflow', invocationRecordId: 'step' } as const;
    const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
    const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId } as const));
    sockets.refuseMachineRpc = true;
    const result = await enqueueWorkflowSessionInput({ credentials: { token: 'account-token', encryption: null },
      sessionId, workflow, text: 'Continue this task', machineAdmissionTransport });
    expect(machineAdmissionTransport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      localId, requestedAction: { v: 1, kind: 'enqueue' },
    }), expect.anything());
    expect(result).toMatchObject({ status: 'held', localId,
      code: 'session_input_target_unavailable', failureCause: { errorCode: 'held_by_person' } });
  });

  it('queues an existing-Session Workflow step before reporting the person hold', async () => {
    heldStop();
    const machineId = 'machine-1';
    const workflow = { purpose: 'invocation', runId: 'workflow', invocationRecordId: 'step' } as const;
    const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
    const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId } as const));
    const onInputAccepted = vi.fn();
    const execute = createProductionWorkflowSessionStepExecutor({
      credentials: { token: 'account-token', encryption: null }, machineId, machineAdmissionTransport,
      createFreshConversation: async () => { throw new Error('Expected the existing Session'); },
      resolveSharedRunConversation: async () => null, resolveProducerConversation: async () => null,
      resolveExistingSessionConversation: async () => ({ sessionId, machineId, directory: '/repo' }),
    });
    const result = await execute({
      runId: workflow.runId, step: { kind: 'step', id: 'send', result: { kind: 'text' },
        document: { text: 'Continue', references: [], attachments: [] }, input: [] },
      invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'send', scope: [] },
        attempt: '0', logicalInvocationRecordId: workflow.invocationRecordId },
      input: { text: 'Continue', references: [], attachments: [], values: [] },
      execution: { conversation: { kind: 'existing_session', sessionId, machineId } }, executionTarget: { kind: 'session' },
      authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
      workspace: { machineId, directory: '/repo', checkoutRootPath: '/repo' },
      beforeInputAdmission: async () => {}, onInputAccepted,
    });
    expect(result).toMatchObject({ kind: 'needs_attention', code: 'held_by_person' });
    expect(machineAdmissionTransport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      localId, requestedAction: { v: 1, kind: 'enqueue' },
    }), expect.anything());
    expect(onInputAccepted).toHaveBeenCalledWith({ kind: 'session', sessionId, localInputId: localId });
  });

  it('an automatic delivery that is not a new send stays held and starts nothing', async () => {
    const stop = heldStop();
    const machineResumeTransport = transport();
    expect(await sendSessionMessage({ credentials: { token: 'account-token', encryption: null },
      idOrPrefix: sessionId, message: 'Continue after the limit', localId: 'automatic-1', wait: false, timeoutMs: 1000,
      machineResumeTransport,
    })).toMatchObject({ ok: false, code: 'held_by_person', admissionResult: { status: 'accepted', localId: 'automatic-1' } });
    expect(machineResumeTransport).not.toHaveBeenCalled();
    expect(receiverMetadata.sessionExplicitStopV1).toEqual(stop);
  });

  it('holds an Agent send under a manager Stop with that cause; only the manager is named its Resume', async () => {
    const stop = { v: 1, cause: 'explicit_stop', requestId: 'manager-stop', requestedAtMs: 1, managerSessionId: 'manager-session' } as const;
    receiverMetadata = { sessionExplicitStopV1: stop };
    const machineResumeTransport = transport();
    const send = (callerSessionId: string, localId: string) => sendSessionMessage({ credentials: { token: 'account-token', encryption: null },
      idOrPrefix: sessionId, message: 'Continue after Stop', localId, wait: false, timeoutMs: 1000,
      explicitMessageSend: true, executionAuthority: 'account_automation', callerSessionId, machineResumeTransport });
    const manager = await send('manager-session', 'manager-send');
    expect(manager).toMatchObject({ ok: false, code: 'held_by_manager', settlementResult: { status: 'held',
      failureCause: { errorCode: 'held_by_manager' },
      recovery: { actionId: 'session.open', input: { sessionId, intent: 'resume' } } } });
    expect(SessionMessageSendResultV1Schema.parse(!manager.ok && manager.settlementResult)).toMatchObject({ status: 'held' });
    const other = await send('other-session', 'other-send');
    expect(other).toMatchObject({ ok: false, code: 'held_by_manager', settlementResult: { failureCause: { errorCode: 'held_by_manager' } } });
    expect(!other.ok && other.settlementResult).not.toHaveProperty('recovery');
    expect(machineResumeTransport).not.toHaveBeenCalled();
    expect(receiverMetadata.sessionExplicitStopV1).toEqual(stop);
  });

  it('a send into a Session without a hold mints no Resume authority', async () => {
    receiverMetadata = {};
    const machineResumeTransport = transport();
    expect(await sendSessionMessage({ credentials: { token: 'account-token', encryption: null },
      idOrPrefix: sessionId, message: 'Ordinary', localId: 'ordinary-unheld', wait: false, timeoutMs: 1000,
      explicitMessageSend: true, machineResumeTransport,
    })).toMatchObject({ ok: true });
    expect(machineResumeTransport.mock.calls[0]?.[1]).not.toHaveProperty('executionAuthorization');
  });
});

it('suppresses an admitted sender before writing or waking a muted receiver', async () => {
  receiverMuteScopes = [{ kind: 'sender_session', sessionId: senderSessionId }];
  const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId: 'muted-send' } as const));
  const machineResumeTransport = vi.fn();
  expect(await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'new instruction', localId: 'muted-send', wait: false, timeoutMs: 1000,
    inputAdmission: protectedSender, machineAdmissionTransport, machineResumeTransport,
  })).toMatchObject({ ok: true, suppressed: true, receiverDelivery: { disposition: 'drop', reason: 'muted' } });
  expect(machineAdmissionTransport).not.toHaveBeenCalled();
  expect(machineResumeTransport).not.toHaveBeenCalled();
  expect(http.post).not.toHaveBeenCalled();
});

it('preserves pre-effect mute for a Workflow invocation carrying Discussion addressing', async () => {
  const discussionAddressing = { discussionId: 'discussion', messageId: 'question', throughSeq: 2, participantSessionId: sessionId };
  receiverMuteScopes = [{ kind: 'source', source: { kind: 'discussion', discussionId: discussionAddressing.discussionId } }];
  const workflow = { purpose: 'invocation', runId: 'run', invocationRecordId: 'invocation' } as const;
  const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
  const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId } as const));
  const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId }));
  expect(await sendSessionMessage({ credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'Workflow input', localId, wait: false, timeoutMs: 1000, machineAdmissionTransport, spawnSession,
    inputAdmission: { request: { v: 2, producer: 'workflow', caller: { kind: 'host' }, permission: {}, workflow,
      discussionAddressing, replyIntent: { mode: 'wait' } },
      provenance: { v: 2, kind: 'workflow_invocation', runId: workflow.runId, invocationRecordId: workflow.invocationRecordId } },
  })).toMatchObject({ ok: true, suppressed: true, receiverDelivery: { disposition: 'drop', reason: 'muted' } });
  expect(machineAdmissionTransport).not.toHaveBeenCalled();
  expect(spawnSession).not.toHaveBeenCalled();
});

it('retains Pending without waking when the sender cannot read receiver policy', async () => {
  muteReadAvailable = false;
  const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId: 'unknown-mute' } as const));
  expect(await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'new instruction', localId: 'unknown-mute', wait: false, timeoutMs: 1000,
    inputAdmission: protectedSender, machineAdmissionTransport,
  })).toMatchObject({ ok: true, waited: false, receiverDelivery: { disposition: 'hold', reason: 'receiver_unavailable' }, admissionResult: {
    status: 'accepted', localId: 'unknown-mute',
  } });
  expect(machineAdmissionTransport).toHaveBeenCalledOnce();
});

it('does not turn descriptive answer attribution into receiver policy authority', async () => {
  receiverMuteScopes = [{ kind: 'sender_session', sessionId: senderSessionId }];
  const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId: 'muted-answer' } as const));
  expect(await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'answer', localId: 'muted-answer', wait: false, timeoutMs: 1000,
    informationDelivery: 'returned_answer', machineAdmissionTransport, resumeInactiveSession: false,
    inputAdmission: { provenance: { v: 1, kind: 'host', producer: 'sessionAction' }, request: {
      v: 1, producer: 'sessionAction', permission: {}, returnedAnswer: {
        requestSessionId: sessionId, requestLocalId: 'original-request', outcome: 'answer', delivery: 'wake',
        answeredBy: { v: 1, kind: 'happierSession', sourceSessionId: senderSessionId, via: 'action' },
      },
    } },
  })).toMatchObject({ ok: true, receiverDelivery: { disposition: 'next_turn' },
    admissionResult: { status: 'accepted', localId: 'muted-answer' },
  });
  expect(machineAdmissionTransport).toHaveBeenCalledOnce();
});

it('suppresses a protected returned sender without inventing an active source turn', async () => {
  receiverMuteScopes = [{ kind: 'sender_session', sessionId: senderSessionId }];
  const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId: 'muted-return' } as const));
  const machineResumeTransport = vi.fn();
  expect(await sendSessionMessage({ credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'answer', localId: 'muted-return', wait: false, timeoutMs: 1000,
    informationDelivery: 'returned_answer', machineAdmissionTransport, machineResumeTransport,
    inputAdmission: { provenance: { v: 1, kind: 'host', producer: 'sessionAction' }, request: {
      v: 1, producer: 'sessionAction', permission: {}, returnedAnswer: {
        requestSessionId: senderSessionId, requestLocalId: 'original-request', outcome: 'cancelled', delivery: 'wake',
        senderSessionId,
      },
    } },
  })).toMatchObject({ ok: true, suppressed: true, receiverDelivery: { disposition: 'drop', reason: 'muted' } });
  expect(machineAdmissionTransport).not.toHaveBeenCalled();
  expect(machineResumeTransport).not.toHaveBeenCalled();
  expect(http.post).not.toHaveBeenCalled();
});

it('holds an automatic Session delivery after Stop that is not a new send', async () => {
  receiverMetadata = { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 1 } };
  const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId: 'held-agent-input' } as const));
  const machineResumeTransport = vi.fn();
  expect(await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'new instruction', localId: 'held-agent-input', wait: false, timeoutMs: 1000,
    inputAdmission: protectedSender, machineAdmissionTransport, machineResumeTransport,
  })).toMatchObject({ ok: true, waited: false, receiverDelivery: { disposition: 'hold', reason: 'explicit_stop' } });
  expect(machineAdmissionTransport).toHaveBeenCalledWith(expect.objectContaining({
    requestedAction: { v: 1, kind: 'enqueue' },
  }), expect.anything());
  expect(machineResumeTransport).not.toHaveBeenCalled();
});

it.each(['agent_send', 'returned_answer'] as const)(
  'does not borrow a parent Session hold or occupancy for an exact Execution Run %s', async (delivery) => {
    receiverActive = true;
    receiverMetadata = { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'parent-stop', requestedAtMs: 1 } };
    const machineAdmissionTransport = vi.fn(async () => ({ status: 'accepted', localId: 'run-return' } as const));
    const machineResumeTransport = vi.fn();
    const result = await sendSessionMessage({
      credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
      message: 'answer for the retained Run', localId: 'run-return', wait: false, timeoutMs: 1000,
      ...(delivery === 'returned_answer' ? { informationDelivery: 'returned_answer' as const } : {}),
      inputAdmission: protectedSender, executionAuthority: 'account_automation',
      recipient: { kind: 'execution_run', runId: 'run-1' },
      machineAdmissionTransport, machineResumeTransport,
    });
    expect(result).toMatchObject({ ok: true, admissionResult: { status: 'accepted', localId: 'run-return' } });
    expect(result).not.toHaveProperty('receiverDelivery');
    expect(machineAdmissionTransport).toHaveBeenCalledWith(expect.objectContaining({
      v: 2, recipient: { kind: 'execution_run', runId: 'run-1' },
    }), expect.anything());
    expect(machineResumeTransport).not.toHaveBeenCalled();
  },
);

it('retains a returned answer in Pending after explicit Stop without resuming or claiming acceptance', async () => {
  receiverMetadata = { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 1 } };
  const machineResumeTransport = vi.fn(async () => ({ type: 'success', sessionId }));
  const sent = await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'The answer is ready', localId: 'returned-answer-held', wait: false, timeoutMs: 1000,
    informationDelivery: 'returned_answer', machineResumeTransport,
  });
  expect(sent).toMatchObject({ ok: true, localId: 'returned-answer-held', waited: false,
    receiverDelivery: { disposition: 'hold', reason: 'explicit_stop' },
    admissionResult: { status: 'accepted', localId: 'returned-answer-held' },
  });
  expect(machineResumeTransport).not.toHaveBeenCalled();
  expect(http.post.mock.calls.find(([url]) => url.endsWith('/pending'))?.[1]).toMatchObject({
    localId: 'returned-answer-held', requestedAction: { v: 1, kind: 'enqueue' },
  });
});

it('queues a returned answer for a busy receiver without steering its active turn', async () => {
  receiverActive = true;
  const machineResumeTransport = vi.fn();
  expect(await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'The answer is ready', localId: 'returned-answer-busy', wait: false, timeoutMs: 1000,
    informationDelivery: 'returned_answer', machineResumeTransport,
  })).toMatchObject({ ok: true, receiverDelivery: { disposition: 'next_turn' } });
  expect(http.post.mock.calls.find(([url]) => url.endsWith('/pending'))?.[1]).toMatchObject({
    requestedAction: { v: 1, kind: 'enqueue' },
  });
  expect(machineResumeTransport).not.toHaveBeenCalled();
});

it('keeps an accepted returned answer pending when its exact Machine cannot resume', async () => {
  const machineResumeTransport = vi.fn(async () => { throw new Error('Machine disconnected'); });
  expect(await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'The answer is ready', localId: 'returned-answer-offline', wait: false, timeoutMs: 1000,
    informationDelivery: 'returned_answer', machineResumeTransport,
  })).toMatchObject({ ok: true, waited: false, admissionResult: { status: 'accepted', localId: 'returned-answer-offline' },
    receiverDelivery: { disposition: 'hold', reason: 'receiver_unavailable' },
    receiverResumeFailure: { ok: false, code: 'resume_failed' },
  });
});

it.each([
  { description: 'fresh activation', didWrite: true, exactActivation: true },
  { description: 'retained activation', didWrite: false, exactActivation: true },
  { description: 'another input owns the activation', didWrite: true, exactActivation: false },
])('leaves the exact managed input with Home only when ACK matches ($description)', async ({ didWrite, exactActivation }) => {
  const localId = 'managed-input';
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner', session: 'paired-terminal' })).toString('base64url')}.signature`;
  let delivery: 'queued' | 'blocked' = 'queued';
  http.post.mockImplementation(async (url: string) => {
    if (url.endsWith('/pending')) return { status: 200, data: {
      didWrite, pending: { localId, status: delivery }, managedActivationLocalId: exactActivation ? localId : 'different-input',
    } };
    if (url.endsWith('/delivery/block')) {
      delivery = 'blocked';
      return { status: 200, data: { ok: true } };
    }
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  const machineResumeTransport = vi.fn(async () => ({ errorCode: 'RPC_FORBIDDEN', error: 'Forbidden' }));
  const result = await sendSessionMessage({
    credentials: { token, encryption: null }, idOrPrefix: sessionId, message: 'continue', localId,
    explicitMessageSend: true, wait: false, replyIntent: { mode: 'wait' }, timeoutMs: 1000,
    machineResumeTransport,
    incomingResumeOptions: { modelSelection: { v: 2, updatedAt: 300, ref: {
      source: 'team_resource', agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'team-model',
      resourceId: 'shared-model', teamId: 'team-1', expectedResourceRevision: 4, deliveryMode: 'brokered',
    } } },
  });
  if (!exactActivation) {
    expect(result).toMatchObject({ ok: false, code: 'authority_unavailable', admissionResult: { status: 'accepted', localId } });
    expect(delivery).toBe('blocked');
    expect(machineResumeTransport).toHaveBeenCalledWith(RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE, expect.anything(), expect.anything());
    return;
  }
  expect(result).toMatchObject({ ok: true, localId, admissionResult: {
    status: didWrite ? 'accepted' : 'alreadyAccepted', localId,
  } });
  expect(delivery).toBe('queued');
  expect(machineResumeTransport).not.toHaveBeenCalled();
});

it.each([
  { description: 'unclaimed input', settlementReply: null },
  { description: 'runner-owned input', settlementReply: { status: 409, error: 'delivery-settlement-conflict' } },
  { description: 'withdrawn Machine authorization', settlementReply: null, typed: true },
])('returns the wake refusal and accepted receipt for $description', async ({ settlementReply, typed }) => {
  const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
    errorCode: 'access_removed', httpStatus: 403 };
  const machineResumeTransport = vi.fn(async () => typed
    ? { ok: false, errorCode: 'authority_unavailable', error: 'Forbidden', failureCause }
    : { errorCode: 'RPC_FORBIDDEN', error: 'Forbidden' });
  http.post.mockImplementation(async (url: string) => {
    if (url.endsWith('/pending')) return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
    if (url.endsWith('/delivery/block')) {
      if (settlementReply) throw pendingHttpRefusal(settlementReply);
      return { status: 200, data: { ok: true } };
    }
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  expect(await sendSessionMessage({ credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'continue', localId: 'wake-refused', wait: false, timeoutMs: 1000, machineResumeTransport,
  })).toMatchObject({ ok: false, code: typed ? 'access_removed' : 'authority_unavailable',
    ...(typed ? { failureCause } : {}), admissionResult: { status: 'accepted', localId: 'wake-refused' } });
  expect(http.post.mock.calls).toContainEqual([
    `https://home.example/v2/sessions/${sessionId}/pending/wake-refused/delivery/block`,
    { reason: 'session_input_target_unavailable' }, expect.anything(),
  ]);
});

it.each([
  { reason: 'machine_offline', requiredFact: 'machine_online', code: 'machine_offline', delivery: ['queued'] },
  { reason: 'machine_operation_capability_unconfirmed', requiredFact: 'machine_operation_capability',
    code: 'target_unavailable', delivery: ['queued', 'blocked'] },
])('settles Send after a Home Machine refusal for $reason', async ({ reason, requiredFact, code, delivery }) => {
  const localId = 'home-refused-input';
  const deliveryEvents: string[] = [];
  http.post.mockImplementation(async (url: string, body: unknown) => {
    if (url.endsWith('/pending')) {
      deliveryEvents.push('queued');
      return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
    }
    if (url.endsWith(`/pending/${localId}/delivery/block`)) {
      expect(body).toEqual({ reason: 'session_input_target_unavailable' });
      deliveryEvents.push('blocked');
      return { status: 200, data: { ok: true } };
    }
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  const machineAvailabilityDiagnostic = { reason, requiredFact, remedy: 'reconnect_machine' };
  const failureCause = { phase: 'rpc.admission.machine', errorClass: 'Error', errorCode: 'machine_unavailable', httpStatus: null };
  const machineResumeTransport = () => socketRpcCodec.decodeResult({ mode: 'plain' }, {
    ok: false, error: 'RPC target unavailable', errorCode: 'target_unavailable',
    effectAttempted: false, failureCause, machineAvailabilityDiagnostic,
  }, 'spawn');
  await expect(sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'Keep this exact input', localId, wait: false, timeoutMs: 1000, machineResumeTransport,
  })).resolves.toMatchObject({
    ok: false, code, failureCause, requestDisposition: 'notSent', effectAttempted: false,
    details: machineAvailabilityDiagnostic, admissionResult: { status: 'accepted', localId },
    startFailure: { code },
  });
  expect(deliveryEvents).toEqual(delivery);
});

it('leaves the message waiting for its computer when Home reports the Machine offline', async () => {
  const localId = 'offline-input';
  const deliveryEvents: string[] = [];
  http.post.mockImplementation(async (url: string, body: unknown) => {
    if (url.endsWith('/pending')) {
      deliveryEvents.push('queued');
      return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
    }
    // A blocked message no longer starts its Session when that computer is back.
    if (url.endsWith(`/pending/${localId}/delivery/block`)) {
      deliveryEvents.push('blocked');
      return { status: 200, data: { ok: true } };
    }
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  const machineResumeTransport = async () => ({
    ok: false, errorCode: 'target_unavailable', error: 'Machine offline', effectAttempted: false,
    details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
  });

  expect(await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'Keep this exact input', localId, wait: false, timeoutMs: 1000, machineResumeTransport,
  })).toMatchObject({ code: 'machine_offline', admissionResult: { status: 'accepted', localId } });
  expect(deliveryEvents).toEqual(['queued']);
});

it.each([
  { failure: 'offline Machine', code: 'machine_offline', message: 'The computer of this Session is offline', start: async () => ({
    ok: false, errorCode: 'target_unavailable', error: 'Machine offline', effectAttempted: false,
    details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } }) },
  { failure: 'broken connection', code: 'resume_failed', message: 'Machine disconnected',
    start: async () => { throw new Error('Machine disconnected'); } },
  // Home has no discard route here: moving this input to Not sent would fail the send.
  { failure: 'earlier runner still ending', code: 'UNEXPECTED', message: 'The existing session runtime could not be verified.',
    start: async () => ({ type: 'error', errorCode: 'UNEXPECTED', runtimeFailureReason: 'runner_presence_unproven',
      errorMessage: 'The existing session runtime could not be verified.' }) },
])('tells an ordinary sender that the message waits and why the Session did not start ($failure)', async ({ code, message, start }) => {
  const localId = 'waiting-input';
  http.post.mockImplementation(async (url: string) => {
    if (url.endsWith('/pending')) return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
    if (url.endsWith('/delivery/block')) return { status: 200, data: { ok: true } };
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  const credentials = { token: 'account-token', encryption: null };
  const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: 'daemon-global', mode: 'plain', ctx: null,
    machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: start },
    machineAdmissionTransport: async request => ({ status: 'accepted', localId: request.localId }) });
  const outcome = await createActionExecutor(deps).execute('session.message.send', {
    sessionId, message: 'Keep this input', localId, requestedAction: { v: 1, kind: 'enqueue' },
  }, { surface: 'cli', authority: 'present_user' });
  expect(outcome).toMatchObject({ ok: true, result: { status: 'accepted', localId, startFailure: { kind: 'launch_error', code, message } } });
});

it.each([
  { errorCode: 'SESSION_DIRECTORY_MISSING', keepPending: true },
  { errorCode: 'agent_cli_missing', keepPending: true },
  { errorCode: 'SPAWN_FAILED', keepPending: false },
])('keeps the carried input only for a recoverable prerequisite ($errorCode)', async ({ errorCode, keepPending }) => {
  let pendingCount = 0;
  http.post.mockImplementation(async (url: string, body: unknown) => {
    if (url.endsWith('/pending')) { pendingCount += 1; return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } }; }
    if (url.endsWith('/pending/resume-refusal-input/discard')) {
      expect(body).toEqual({ reason: 'resume_failed' });
      pendingCount -= 1;
      return { status: 200, data: { ok: true, pendingCount } };
    }
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  const machineResumeTransport = vi.fn(async () => ({ type: 'error', errorCode, errorMessage: 'Machine could not resume' }));
  await expect(sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'continue', localId: 'resume-refusal-input', wait: false, timeoutMs: 1000,
    machineResumeTransport,
  })).resolves.toMatchObject({
    ok: false, code: errorCode,
    admissionResult: { status: 'accepted', localId: 'resume-refusal-input' },
    ...(keepPending
      ? { startFailure: { kind: 'launch_error', code: errorCode } }
      : { settlementResult: { status: 'failed', code: 'resume_failed', localId: 'resume-refusal-input' } }),
  });
  expect(machineResumeTransport).toHaveBeenCalledOnce();
  expect(pendingCount).toBe(keepPending ? 1 : 0);
});

it.each(['SESSION_DIRECTORY_MISSING', 'agent_cli_missing'])('settles an existing-Session Workflow with the launch refusal %s', async errorCode => {
  const workflow = { purpose: 'invocation', runId: 'workflow', invocationRecordId: 'step' } as const;
  const localId = deriveWorkflowSessionInputLocalIdV2(workflow);
  const credentials = { token: 'account-token', encryption: null };
  machine.resume = { type: 'error', errorCode, errorMessage: 'The Machine refused to start the Session.' };
  const socket = createApiSessionSocketStub({ connected: true });
  sockets.connect.mockImplementation(() => ({ socket, transport: createSocketTransportAdapter(socket as never) }));
  const readSession = http.get.getMockImplementation();
  let discarded: unknown;
  http.post.mockImplementation(async (url: string, body: unknown) => {
    if (url.endsWith('/pending')) return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
    if (!url.endsWith(`/pending/${encodeURIComponent(localId)}/discard`)) throw new Error(`Unexpected HTTP request: ${url}`);
    expect(body).toMatchObject({ reason: 'resume_failed', errorDetail: { kind: 'launch_error', code: errorCode } });
    const request = body as { reason: string; errorDetail: unknown };
    discarded = { localId, createdAt: 2, discardedAt: 3, status: 'discarded', discardedReason: request.reason,
      failure: { code: request.reason, errorDetail: request.errorDetail } };
    return { status: 200, data: { ok: true, didUpdate: true } };
  });
  http.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/pending?includeDiscarded=true')) return { status: 200, data: { pending: discarded ? [discarded] : [] } };
    if (url.endsWith(`/messages/by-local-id/${encodeURIComponent(localId)}`)) throw pendingHttpRefusal({ status: 404, error: 'message_not_found' });
    if (url.includes('/messages/reply') && !url.endsWith('/messages/reply-capability')) {
      throw pendingHttpRefusal({ status: 404, error: 'reply_not_found' });
    }
    return readSession?.(url);
  });
  const admitted = await enqueueWorkflowSessionInput({ credentials, sessionId, workflow, text: 'Continue',
    machineAdmissionTransport: async () => ({ status: 'accepted', localId }) });
  expect(admitted, JSON.stringify({ admitted, get: http.get.mock.calls.map(([url]) => url),
    post: http.post.mock.calls.map(([url]) => url) })).toMatchObject({ status: 'accepted', localId });
  const observed = await observeWorkflowSessionInputResult({ credentials, sessionId, localId, snapshotAtMs: Date.now() });
  expect(observed.ok && classifyWorkflowSessionInputResult(observed.result)).toMatchObject({ kind: 'failed', code: errorCode });
  await expect(waitForSessionInputResult({
    credentials, idOrPrefix: sessionId, localId, observeReply: true,
    observation: { kind: 'snapshot', atMs: Date.now() },
  })).resolves.toMatchObject({ ok: true, blockedSend: {
    settlementResult: { status: 'failed', code: 'resume_failed', errorDetail: { kind: 'launch_error', code: errorCode } },
  } });
  expect(discarded).toBeDefined();
});

it.each(['daemon_draining', 'daemon_shutting_down'] as const)('keeps an accepted input waiting when the daemon is replaced before it starts the Session (%s)', async code => {
  const machineResumeTransport = vi.fn(async () => projectDaemonSpawnUnavailable(code, 'Daemon is being replaced'));
  // The Home fixture has no discard route: settling this input would fail the send.
  await expect(sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'continue', localId: 'daemon-replacement-input', wait: false, timeoutMs: 1000, machineResumeTransport,
  })).resolves.toMatchObject({ ok: true, waited: false,
    admissionResult: { status: 'accepted', localId: 'daemon-replacement-input' } });
  expect(machineResumeTransport).toHaveBeenCalledOnce();
  expect(http.post.mock.calls.map(([url]) => String(url)).filter(url => url.endsWith('/discard'))).toEqual([]);
});

it.each(['before its process', 'while its Agent loaded'] as const)('keeps a message waiting when its Session was stopped %s', async stopped => {
  const spawn = createSessionStartupProjectSpawn({ context: undefined, stopSession: async () => true,
    spawnSession: async () => stopped === 'before its process'
      ? projectDaemonSpawnUnavailable('intent_changed', 'Session resume admission unavailable') : { type: 'success', sessionId },
    awaitAgentSessionOpen: async () => ({ status: 'runner_exited', code: 'intent_changed', childExit: { code: 1, signal: null } }) });
  // The Home fixture has no discard route for this input: settling it would fail the send.
  http.post.mockImplementation(async (url: string) => {
    if (url.endsWith('/pending')) return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  const result = await sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'continue', localId: 'stopped-start-input', wait: false, timeoutMs: 1000,
    machineResumeTransport: async () => await spawn({ directory: '/repo', existingSessionId: sessionId }),
  });
  expect(result).toMatchObject({ ok: false, code: 'intent_changed', spawnErrorCode: 'DAEMON_RPC_UNAVAILABLE',
    admissionResult: { status: 'accepted', localId: 'stopped-start-input' },
    startFailure: { kind: 'launch_error', code: 'intent_changed' } });
  expect(result).not.toHaveProperty('settlementResult');
});

it('retains the typed Machine refusal through ordinary Send after accepting Pending custody', async () => {
  const errorDetail = { kind: 'launch_error', code: 'requester_session_custody_unavailable',
    message: 'Requester Session custody is unavailable' } as const;
  const machineResumeTransport = vi.fn(async () => ({ type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED',
    errorMessage: errorDetail.message, errorDetail, runtimeFailureReason: 'runner_authority_unavailable' }));
  await expect(sendSessionMessage({
    credentials: { token: 'account-token', encryption: null }, idOrPrefix: sessionId,
    message: 'continue', localId: 'typed-resume-refusal', wait: false, timeoutMs: 1000, machineResumeTransport,
  })).resolves.toMatchObject({ ok: false, code: errorDetail.code,
    spawnErrorCode: 'SPAWN_VALIDATION_FAILED', runtimeFailureReason: 'runner_authority_unavailable', errorDetail,
    admissionResult: { status: 'accepted', localId: 'typed-resume-refusal' },
  });
});

it.each(['settled', 'retained'] as const)('shows a known signed-out approval answer with %s Pending custody', async custody => {
  const { presentApprovalResultDelivery } = await import('../../../../ui/sources/components/approvals/approvalResultDelivery');
  const { t } = await import('../../../../ui/sources/text');
  const artifactId = 'title-approval';
  const localId = 'approval-result:title-approval';
  let request: ReturnType<typeof ApprovalRequestV2Schema.parse> | null = null;
  let title = '';
  let effects = 0;
  let pending = false;
  let signedIn = false;
  let deliveries = 0;
  const credentials = { token: 'account-token', encryption: null };
  const send = createCliActionDeps({ credentials, token: credentials.token, sessionId: 'daemon-global', mode: 'plain', ctx: null,
    machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: async () => {
      if (!signedIn) return { type: 'error', errorCode: 'agent_signed_out', agentId: 'claude', errorMessage: 'The Agent needs sign-in' };
      expect(pending).toBe(true);
      deliveries++;
      pending = false;
      receiverActive = true;
      return { type: 'success', sessionId };
    } },
    machineAdmissionTransport: async input => {
      expect(input.localId).toBe(localId);
      pending = true;
      return { status: 'accepted', localId };
    } });
  const post = http.post.getMockImplementation();
  http.post.mockImplementation(async (url: string, body: unknown) => {
    if (!url.endsWith(`/pending/${encodeURIComponent(localId)}/discard`)) return post?.(url, body);
    expect(body).toMatchObject({ reason: 'resume_failed', errorDetail: { kind: 'launch_error', code: 'agent_signed_out' } });
    if (custody === 'retained') throw pendingHttpRefusal({ status: 503, error: 'service-unavailable' });
    pending = false;
    return { status: 200, data: { ok: true } };
  });
  const executor = createActionExecutor({
    sessionSendMessage: send.sessionSendMessage,
    approvalsCreate: async ({ request: next }) => {
      request = ApprovalRequestV2Schema.parse(next);
      return { artifactId };
    },
    approvalsGet: async () => request,
    approvalsUpdate: async ({ request: value, expectedStatus }) => {
      const next = ApprovalRequestV2Schema.parse(value);
      const transition = decideApprovalRequestTransition(request!, next, { expectedStatus });
      if (!transition.ok) return transition;
      request = next;
      return { ok: true };
    },
    isApprovalExecutionOriginCurrent: async () => true,
    sessionStateFieldSet: async ({ value }) => {
      title = String(value);
      effects++;
      return { ok: true };
    },
  });
  const home = { runtimeAccountId: 'account', serverId: 'home', serverIdentityId: 'home' };
  const reviewer = { ...home, surface: 'ui', authority: 'present_user' } as const;
  expect(await executor.execute('session.title.set', { title: 'Reviewed title' }, {
    ...home, surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId,
    defaultSessionMachineId: 'machine-1',
    actionRequestAttributionV1: materializeActionRequestAttributionV1({
      requestRef: 'title-ask', requester: { serverId: 'home', accountId: 'account' },
      persona: { serverId: 'home', sessionId }, origin: null,
    }),
    actionRequestId: 'title-ask', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'session.title.set': { approvalRequiredSurfaces: ['agent'] },
    } }),
  })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
  const decision = await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, reviewer);
  const delivery = { status: custody === 'retained' ? 'held' : 'rejected', code: 'session_input_target_unavailable',
    failureCause: { errorCode: 'agent_signed_out' } };
  expect({ title, effects, pending }).toEqual({ title: 'Reviewed title', effects: 1, pending: custody === 'retained' });
  expect(decision).toMatchObject({ ok: true, result: { status: 'executed', delivery } });
  const reopened = await executor.execute('approval.request.get', { artifactId }, reviewer);
  expect(reopened).toMatchObject({ ok: true, result: { request: { delivery } } });
  expect(presentApprovalResultDelivery(request!['delivery'])).toMatchObject({
    kind: 'not_sent', detail: t('session.askRecord.notSent'), subtitle: t('approvals.deliveryAgentSignedOut'),
  });

  signedIn = true;
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, reviewer))
      .toMatchObject({ ok: true, result: { status: 'executed', delivery: { status: 'accepted', localId } } });
  }
  expect({ effects, deliveries, pending }).toEqual({ effects: 1, deliveries: 1, pending: false });
});

function pendingHttpRefusal(reply: { status: number; error: string }) {
  return Object.assign(new AxiosError(`Request failed with status code ${reply.status}`), {
    response: { status: reply.status, data: { error: reply.error } },
  });
}

it.each([
  { entry: 'service', description: 'retained input through the service' },
  { entry: 'action', description: 'retained input through the Action' },
  { entry: 'continuity-action', description: 'continuity refusal through the Action' },
  { entry: 'workflow', description: 'requester Session custody refused through the Workflow' },
  { entry: 'action', description: 'withdrawn shared model through the Action', withdrawnShare: true,
    startupText: /You no longer have access to this shared model\. Choose another model\./u },
  { entry: 'action', description: 'signed-out Connected Account through the Action', connectedAccountFailure: 'reconnect_required',
    startupText: /signed out.*Sign it in again or choose another account \(connected_service_credential_reconnect_required\)\. Use Re-queue/u },
  { entry: 'action', description: 'signed-out Connected Account with delivery settlement unavailable',
    connectedAccountFailure: 'reconnect_required', settlementReply: { status: 503, error: 'service-unavailable' }, unsettled: true,
    acceptedStartupText: /Its Session could not start: .*signed out.*Sign it in again or choose another account \(connected_service_credential_reconnect_required\)\./u },
  { entry: 'action', description: 'temporary Connected Account refresh failure through the Action', connectedAccountFailure: 'transient_refresh_failed',
    startupText: /could not start: connected_service_credential_refresh_unavailable\. Use Re-queue/u },
  { entry: 'action', description: 'runner-owned input through the Action', settlementReply: { status: 409, error: 'delivery-settlement-conflict' } },
  { entry: 'action', description: 'input already removed from Pending through the Action', settlementReply: { status: 404, error: 'not-found' } },
  { entry: 'service', description: 'unrecognized settlement failure through the service', settlementReply: { status: 409, error: 'pending-mutation-conflict' }, unsettled: true },
  { entry: 'service', description: 'missing Session through the service', settlementReply: { status: 404, error: 'session-not-found' }, unsettled: true },
  { entry: 'service', description: 'Home unavailable during settlement through the service', settlementReply: { status: 503, error: 'service-unavailable' }, unsettled: true },
  { entry: 'action', description: 'Home unavailable during settlement through the Action', settlementReply: { status: 503, error: 'service-unavailable' }, unsettled: true },
] as const)('handles a waiting send startup refusal for $description', async row => {
  const { entry } = row;
  const unsettled = 'unsettled' in row && row.unsettled;
  const settlementFailure = 'settlementReply' in row && row.settlementReply ? pendingHttpRefusal(row.settlementReply) : null;
  const localId = 'failed-start-later-send';
  let admittedLocalId = localId;
  receiverMetadata = { lifecycleState: 'failed' };
  const connectedAccountRefusal = 'connectedAccountFailure' in row && row.connectedAccountFailure
    ? buildConnectedServiceCredentialRefreshSpawnErrorResult({
      agentId: 'claude',
      error: new ConnectedServiceSpawnCredentialRefreshError({
        kind: row.connectedAccountFailure, serviceId: 'happier.agent.claude/claude-subscription', profileId: 'work',
      }),
    })
    : null;
  const withdrawnShare = 'withdrawnShare' in row;
  const errorDetail = connectedAccountRefusal?.errorDetail ?? (withdrawnShare ? {
    kind: 'session_creation_team_credential_refused', code: 'session_team_credential_binding_rejected', reason: 'disabled',
  } as const : entry === 'continuity-action' ? { kind: 'connected_service_resume_unreachable',
    continuityErrorCode: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity', agentId: 'gemini',
    reason: 'gemini_resume_unreachable', uxDiagnostic: { code: 'provider_session_state_unavailable_for_resume',
      failurePhase: 'continuity', source: 'spawn_resume', agentId: 'gemini', retryable: false,
      suggestedActions: ['start_fresh_under_selected_account', 'resume_current_account', 'open_connected_accounts'],
      diagnostics: { reason: 'gemini_resume_unreachable' } } } as const
    : entry === 'workflow' ? { kind: 'launch_error', code: 'requester_session_custody_unavailable',
      message: 'The requester Session credential custody is unavailable.' } as const
    : { kind: 'launch_error', code: 'agent_startup_model_reconciliation_failed',
    message: 'Review the selected model.', failureCause: { code: 'agent_startup_model_reconciliation_failed',
      phase: 'client_start', failureReason: 'model_selection_required', retryable: false },
    childExit: { code: 1, signal: null, stderrHead: 'Error: cannot open /home/alice/private-repo/.env' },
    spawnFailure: { reason: 'too_many_open_files', errno: 'EMFILE', cwd: '/home/alice/private-repo' } } as const);
  // Pending settlement is plaintext on the server: only the typed cause leaves this CLI.
  const settledCause = connectedAccountRefusal ? projectPendingDeliveryFailureCauseV1(errorDetail)
    : withdrawnShare ? { kind: 'launch_error', code: 'team_credential_access_removed' }
    : entry === 'continuity-action' ? { kind: 'connected_service_resume_unreachable',
    uxDiagnostic: { code: 'provider_session_state_unavailable_for_resume', failurePhase: 'continuity',
      source: 'spawn_resume', retryable: false,
      suggestedActions: ['start_fresh_under_selected_account', 'resume_current_account', 'open_connected_accounts'] } }
    : entry === 'workflow' ? projectPendingDeliveryFailureCauseV1(errorDetail)
    : { kind: 'launch_error', code: 'agent_startup_model_reconciliation_failed',
      failureCause: { code: 'agent_startup_model_reconciliation_failed', phase: 'client_start',
        failureReason: 'model_selection_required', retryable: false },
      childExit: { code: 1, signal: null }, spawnFailure: { reason: 'too_many_open_files', errno: 'EMFILE' } };
  let retainedInput: unknown;
  let handledSettlementRequest = false;
  const readSession = http.get.getMockImplementation();
  http.get.mockImplementation(async (url: string) => {
    if (url.endsWith(`/messages/by-local-id/${encodeURIComponent(admittedLocalId)}`)) {
      throw { response: { status: 404, data: { error: 'message_not_found' } } };
    }
    if (url.endsWith(`/pending?includeDiscarded=true`)) return { status: 200, data: { pending: [] } };
    return readSession?.(url);
  });
  const socket = createApiSessionSocketStub({ connected: true });
  // Socket.IO is a genuine boundary; the shared observer and its existing wait budget stay real.
  sockets.connect.mockImplementation(() => ({ socket, transport: createSocketTransportAdapter(socket as never) }));
  http.post.mockImplementation(async (url: string, body: unknown) => {
    if (url.endsWith(`/v2/sessions/${sessionId}/pending`)) {
      expect(retainedInput).toBeUndefined();
      retainedInput = body;
      return { status: 200, data: { didWrite: true, terminal: false, suppressed: false } };
    }
    if (url.endsWith(`/pending/${encodeURIComponent(admittedLocalId)}/discard`)) {
      expect(body).toEqual({ reason: 'resume_failed', errorDetail: settledCause });
      expect(JSON.stringify(body)).not.toMatch(/private-repo|cannot open|Review the selected model|gemini_resume_unreachable/u);
      handledSettlementRequest = true;
      if (settlementFailure) throw settlementFailure;
      return { status: 200, data: { ok: true, didUpdate: true } };
    }
    throw new Error(`Unexpected HTTP request: ${url}`);
  });
  let admittedSpawnNonce: string | undefined;
  const machineResumeTransport = vi.fn(async (method: string, request: unknown) => {
    if (method === RPC_METHODS.SPAWN_HAPPY_SESSION) {
      if (connectedAccountRefusal) return connectedAccountRefusal;
      // The Action admits first and observes the reply separately. Only the service asks Spawn to await readiness.
      if (entry !== 'service') return { type: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Resume refused', errorDetail };
      const nonce = request && typeof request === 'object' ? Reflect.get(request, 'spawnNonce') : undefined;
      admittedSpawnNonce = typeof nonce === 'string' ? nonce : undefined;
      return { type: 'success', sessionId, ...(admittedSpawnNonce ? { spawnNonce: admittedSpawnNonce } : {}) };
    }
    if (method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE) {
      expect(request).toMatchObject({ spawnNonce: admittedSpawnNonce });
      return { status: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Resume refused', errorDetail };
    }
    throw new Error(`Unexpected Machine request: ${method}`);
  });
  const credentials = { token: 'account-token', encryption: null };
  const expectedFailure = { status: 'failed', code: 'resume_failed', localId, errorDetail,
    admissionResult: { status: 'accepted', localId } };
  if (entry === 'service') {
    const send = sendSessionMessage({ credentials, idOrPrefix: sessionId,
      message: 'Keep this prompt for recovery', localId, wait: true, timeoutMs: 1000, machineResumeTransport,
    });
    const outcome = await send;
    expect(outcome).toMatchObject({ ok: false, code: 'agent_startup_model_reconciliation_failed', errorDetail,
      admissionResult: { status: 'accepted', localId },
      ...(unsettled ? { startFailure: errorDetail } : { settlementResult: expectedFailure }) });
    if (unsettled) expect(outcome).not.toHaveProperty('settlementResult');
  } else {
    const deps = createCliActionDeps({ token: credentials.token, credentials, sessionId: 'daemon-global',
      mode: 'plain', ctx: null, machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: machineResumeTransport },
      machineAdmissionTransport: async request => {
        expect(retainedInput).toBeUndefined();
        retainedInput = request;
        admittedLocalId = request.localId;
        return { status: 'accepted', localId: request.localId };
      } });
    const executor = createActionExecutor(deps);
    if (entry === 'workflow') {
      const definition: WorkflowDefinitionV1 = { version: 1, defaults: {}, inputs: [], blocks: [
        { kind: 'action', id: 'message', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: {
          sessionId: { kind: 'literal', value: sessionId },
          message: { kind: 'literal', value: 'Keep this prompt for recovery' },
          localId: { kind: 'literal', value: localId },
          reply: { kind: 'literal', value: 'wait' }, timeoutSeconds: { kind: 'literal', value: 1 },
          requestedAction: { kind: 'literal', value: { v: 1, kind: 'enqueue' } },
        } },
      ] };
      const workspace = { machineId: 'machine-1', directory: '/repo', checkoutRootPath: '/repo' };
      const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition, context: { source: { kind: 'inline' }, inputs: {}, machineId: workspace.machineId,
          executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
          authorization: { principal: { kind: 'host' } } },
        admission: { kind: 'user' },
        effects: { resolveTargetAvailability: async () => true,
          resolveSessionTarget: async () => ({ address: { serverId: 'home', sessionId }, machineId: workspace.machineId }),
          readActionContract: async () => freezeWorkflowActionContractV1(
            actionSpecToActionDefinitionV1(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1)),
          ),
        },
      });
      if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
      const store = createInMemoryWorkflowCoordinatorStore();
      const coordinator = createWorkflowCoordinator({ store, resolveWorkspace: async () => ({ ok: true, workspace }),
        executeStep: async () => { throw new Error('Message does not start a Workflow Agent'); },
        action: { executor, buildContext: async params => ({ ...buildWorkflowActionContext(params),
          surface: 'ui', authority: 'present_user' }),
          observeRun: async () => { throw new Error('Message does not observe a Run'); } },
      });
      const result = await coordinator.run({ ...accepted.snapshot, runId: 'custody-refused' });
      if (!('code' in errorDetail)) throw new Error('This refusal carries a code');
      expect(result, JSON.stringify(store.list())).toMatchObject({ state: 'interrupted', reason: errorDetail.code });
      expect(store.list().find(record => record.blockId === 'message')).toMatchObject({
        lifecycle: 'failed', reason: errorDetail.code, result: { ...expectedFailure, localId: admittedLocalId,
          admissionResult: { status: 'accepted', localId: admittedLocalId } },
      });
    } else {
      const outcome = await executor.execute('session.message.send', {
        sessionId, message: 'Keep this prompt for recovery', localId, reply: 'wait', timeoutSeconds: 1,
        requestedAction: { v: 1, kind: 'enqueue' },
      }, { surface: 'ui', authority: 'present_user' });
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error(outcome.error);
      expect(SessionMessageSendResultV1Schema.parse(outcome.result)).toEqual(
        unsettled ? { status: 'accepted', localId, startFailure: errorDetail } : expectedFailure,
      );
      if ('startupText' in row && row.startupText) {
        expect(await classifyActionCliResult(SESSION_MESSAGE_SEND_ACTION_ID_V1, outcome.result)).toMatchObject({
          errorCode: 'resume_failed',
          errorMessage: expect.stringMatching(row.startupText),
          details: { errorDetail },
        });
      }
      if ('acceptedStartupText' in row && row.acceptedStartupText) {
        const command = await findCompiledActionCliCommandAsync(['session', 'send']);
        const presentation = await loadActionCliPresentation(SESSION_MESSAGE_SEND_ACTION_ID_V1);
        if (!command || !presentation?.presentSuccess) throw new Error('Session Send presentation unavailable');
        const output = captureConsoleText();
        try {
          expect(await presentation.presentSuccess(outcome.result, { command, json: false, input: { sessionId }, callerInput: {} })).toBe(true);
          expect(output.text()).toMatch(row.acceptedStartupText);
        } finally { output.restore(); }
      }
    }
  }
  expect(handledSettlementRequest).toBe(true);
  expect(retainedInput).toMatchObject({ localId: admittedLocalId, content: { t: 'plain', v: {
    content: { text: 'Keep this prompt for recovery' },
  } } });
});
