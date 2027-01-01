import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER,
  buildApprovalRequestArtifactHeaderV1, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PENDING_INPUT_PROTOCOL_VERSION_V4 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { ApprovalRequestV2Schema, buildApprovalRequesterConfirmationV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalExecutionOriginV1, createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createLiveCliApprovalOrigin } from '@/session/actions/approvals/liveOrigin';
import type { Socket } from 'socket.io-client';
import { createSessionMembershipReadFixture } from '../../../../../packages/protocol/src/sessions/read/sessionReadBatchV1.testkit';
import { registerApprovalRpcHandlers } from './approvals';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary,
  restoreServerAccountForTest } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '../../../../ui/sources/dev/testkit/fixtures/featureFixtures';
import { createActionExecutorBoundaryFixture } from '../../../../ui/sources/dev/testkit/fixtures/actionExecutorBoundary';
import { createSessionFixture } from '../../../../ui/sources/dev/testkit/fixtures/sessionFixtures';
import { installLocalStorageMock, installWebLockManagerMock } from '../../../../ui/sources/auth/storage/tokenStorage.web.testHelpers';
import { installVitestRnShim } from '../../../../ui/sources/dev/vitestRnShim';

vi.mock('socket.io-client', async importOriginal => (
  await import('../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native-unistyles', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/unistyles')
).createUnistylesMock());
vi.mock('expo-updates', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')
).createExpoUpdatesMock());
vi.mock('expo-file-system', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/expoFileSystem')
).createExpoFileSystemFileMock().module);
vi.mock('react-native-typography', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeTypography')
).createReactNativeTypographyMock());
vi.mock('@shopify/react-native-skia', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')
).createReactNativeSkiaMock());
vi.mock('../../../../ui/sources/modal', async () => (
  await import('../../../../ui/sources/dev/testkit/mocks/modal')
).createModalModuleMock().module);

installVitestRnShim();
const browserStorage = installLocalStorageMock();
afterAll(() => browserStorage.restore());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const outgoing: SocketRpcRequestPayload[] = [];
const liveOrigins = new Map<string, Socket>();
let decisionReceiver: ((input: unknown) => Promise<unknown>) | null = null;
installDisconnectedServerSocketBoundary(socket => {
  configureConnectedServerSocketBoundary(socket);
  // Home's register/forward boundary; the CLI manager and both codecs stay real.
  vi.spyOn(socket, 'emit').mockImplementation((event: string, ...args: unknown[]) => {
    const packet = args[0];
    if (event === SOCKET_RPC_EVENTS.REGISTER && packet && typeof packet === 'object' && 'method' in packet
      && typeof packet.method === 'string') {
      liveOrigins.set(packet.method, socket);
      queueMicrotask(() => { for (const listener of socket.listeners(SOCKET_RPC_EVENTS.REGISTERED)) listener(packet); });
    }
    return socket;
  });
  vi.spyOn(socket, 'timeout').mockReturnValue(socket);
  vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event: string, payload: SocketRpcRequestPayload) => {
    if (event === SOCKET_RPC_EVENTS.CALL) outgoing.push(payload);
    const origin = event === SOCKET_RPC_EVENTS.CALL ? liveOrigins.get(payload.method) : undefined;
    if (origin) return { ok: true, result: await new Promise(resolve => {
      for (const listener of origin.listeners(SOCKET_RPC_EVENTS.REQUEST)) {
        listener({ ...payload, callerAuthority: 'present_user' }, resolve);
      }
    }) };
    return { ok: true, result: decisionReceiver && event === SOCKET_RPC_EVENTS.CALL
      ? await decisionReceiver(payload.params) : { ok: true } };
  });
});

// Literal UI imports keep the actual producer visible to the canonical CLI
// test-ui typecheck partition; native setup precedes loading its runtime graph.
const { createDefaultActionExecutor } = await import('../../../../ui/sources/sync/ops/actions/defaultActionExecutor');
const { getStorage } = await import('../../../../ui/sources/sync/domains/state/storage');
type StoreState = ReturnType<ReturnType<typeof getStorage>['getState']>;
let initialState: StoreState;
let executor: ReturnType<typeof createDefaultActionExecutor>;
let homeId: string;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
let webLocks: ReturnType<typeof installWebLockManagerMock>;
const installation = installationKeyPairFixture(new Uint8Array(32).fill(29));

beforeEach(async () => {
  webLocks = installWebLockManagerMock();
  installHomeGovernanceBoundaries(homes);
  const { setRuntimeFetch } = await import('../../../../ui/sources/utils/system/runtimeFetch');
  setRuntimeFetch(homes.request);
  const { loadSyncSingletonForTests } = await import('../../../../ui/sources/dev/testkit/harness/syncSingletonLoader');
  await loadSyncSingletonForTests();
  initialState = getStorage().getState();
  homeId = await homes.addHome({ name: 'Requester Approval Home', serverUrl: 'https://requester-approval.test',
    serverIdentityId: 'srv_approval_home', accountId: 'account-a', currentAccount: true });
  const baseFeatures = createRootLayoutFeaturesResponse();
  const features = createRootLayoutFeaturesResponse({ capabilities: { session: {
    ...baseFeatures.capabilities.session, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 },
  } } });
  homes.answer(homeId, '/v1/features', { body: features });
  homes.answer(homeId, '/v1/features/authenticated', { body: features });
  homes.answer(homeId, '/v2/cursor', { body: { cursor: '0' } });
  const token = homes.findByServerUrl('https://requester-approval.test')?.token;
  if (!token) throw new Error('missing_current_account_credential');
  connection = await restoreServerAccountForTest({ serverUrl: 'https://requester-approval.test',
    serverIdentityId: 'srv_approval_home', accountId: 'account-a', request: homes.request, credentials: { token } });
  getStorage().getState().applySettingsForScope({ serverId: connection.serverId, accountId: 'account-a' }, getStorage().getState().settings, 0);
  getStorage().setState({ sessions: { s1: createSessionFixture({ id: 's1', serverId: connection.serverId, active: true }) } });
  executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => homeId });
  outgoing.length = 0;
  liveOrigins.clear();
  decisionReceiver = null;
});

afterEach(async () => {
  decisionReceiver = null;
  await connection.dispose();
  const { serverScopedRpcSocketPool } = await import('../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
  const { resetScopedMachineTransportCacheForTests } = await import('../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
  await serverScopedRpcSocketPool.stopAll();
  resetScopedMachineTransportCacheForTests();
  await homes.reset();
  const { resetRuntimeFetch } = await import('../../../../ui/sources/utils/system/runtimeFetch');
  resetRuntimeFetch();
  getStorage().setState(initialState, true);
  vi.restoreAllMocks();
  webLocks.restore();
});

describe('authenticated requester approval transport from the app to its original Bot', () => {
  it.each([
    { decision: 'approve', surface: 'ui' }, { decision: 'reject', surface: 'ui' }, { decision: 'cancel', surface: 'ui' },
    { decision: 'approve', surface: 'voice' }, { decision: 'reject', surface: 'voice' },
    { decision: 'approve', surface: 'ui', approvalUnavailable: true },
    { decision: 'approve', surface: 'ui', approverLeaves: true },
  ] as const)('returns the original Bot’s $surface $decision outcome without editing the viewer Artifact', async (scenario) => {
    const { decision, surface } = scenario;
    const approvalUnavailable = 'approvalUnavailable' in scenario;
    const approverLeaves = 'approverLeaves' in scenario;
    const reported: string[] = [];
    const actionId = 'session.message.send';
    const actionArgs = { sessionId: 'destination', message: 'exact preview' };
    const caller = { kind: 'session' as const, sessionId: 's1', starterDepth: 0, turnDepth: 0 };
    const target = { kind: 'session' as const, sessionId: 'destination' };
    const causalPermissionAuthority = { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: 'yolo' as const };
    const actionRequestAttributionV1 = { requestRef: 'request-from-bob', requester: { serverId: homeId, accountId: 'account-a' },
      persona: { serverId: homeId, sessionId: 'original-manager-on-other-machine' }, origin: null };
    const sourceContext: ActionExecutorContext = {
      surface: 'agent', authority: 'account_automation', serverId: homeId,
      serverIdentityId: 'srv_approval_home', runtimeAccountId: 'bot-owner', actionRequestId: 'bot-request',
      actionCaller: caller, defaultSessionId: 's1', callerPermissionMode: 'yolo', causalPermissionAuthority,
      sessionInputSource: { sourceSessionId: 's1', sourceTurnId: 'turn-1', via: 'action' },
      actionRequestAttributionV1,
      externalActionTarget: target,
      externalActionExecutionAuthorization: { v: 1, token: 'original-bot-source', binding: {
        serverIdentityId: 'srv_approval_home', accountId: 'bot-owner', custodianAccountId: 'bot-owner',
        machineId: 'original-machine', installationId: 'installation-1', actionId, requestId: 'bot-request', target,
        authentication: { kind: 'account', tokenEpoch: 0 },
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId: 'bot-request', target, input: actionArgs }),
        sessionActionOrigin: { v: 1, caller, sourceTurnId: 'turn-1', callerPermissionMode: 'yolo', causalPermissionAuthority, requestId: 'bot-request', actionRequestAttributionV1 },
        sessionActionSource: { machineId: 'original-machine', installationId: 'installation-1' },
      } },
      signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({ authorizationToken: args.authorization.token,
        actionId: args.actionId, target: args.target, input: args.input, privateKey: installation.secretKey,
        requesterConfirmation: args.requesterConfirmation, sessionTargetsV1: args.sessionTargetsV1 }),
    };
    const requesterConfirmation = buildApprovalRequesterConfirmationV1({ context: sourceContext, actionId, input: actionArgs });
    if (!requesterConfirmation) throw new Error('Expected admitted requester subject');
    const executionOriginV1 = buildApprovalExecutionOriginV1({ actionId, input: actionArgs,
      targetSessionId: 'destination', requesterConfirmation, context: sourceContext });
    if (!executionOriginV1) throw new Error('Expected signed requester preview');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: 's1' }, requestedSurface: 'agent', summary: 'Send exact preview',
      actionId, actionArgs, executionOriginV1, requesterConfirmation,
      ...(approverLeaves ? { approval: { flow: 'deferred', result: 'required' } } : {}) });
    const response = await homes.artifacts(homeId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
      id: 'requester-preview', header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    }) });
    expect(response?.ok).toBe(true);
    const { apiSocket } = await import('../../../../ui/sources/sync/api/session/apiSocket');
    await new Promise<void>(resolve => {
      const unsubscribe = apiSocket.onStatusChange(status => {
        if (status === 'connected') queueMicrotask(() => { unsubscribe(); resolve(); });
      });
    });
    const originalBody = homes.artifacts(homeId).readPlainBody('requester-preview');
    homes.requests.length = 0;
    outgoing.length = 0;
    let remoteStored = request;
    const remote = createActionExecutor(createActionExecutorBoundaryFixture({
      actionAutomations: createActionAutomationPortV1({ accountId: 'bot-owner', seed: async () => ({ v: 1, rows: [] }),
        settle: async () => undefined }),
      approvalsGet: async () => {
        if (approvalUnavailable) throw new Error('Approval storage unavailable');
        return remoteStored;
      },
      approvalsUpdate: async ({ request: next }) => {
        remoteStored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(next)));
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
      // Another person's work reaches the shared Session and the ones it leads.
      sessionRead: async ({ sessionIds }) => createSessionMembershipReadFixture(sessionIds, ['destination']),
      sessionStatusGet: async () => ({ ok: true, session: { id: 'destination', machineId: 'destination-machine' } }),
      resolveAgentStartContext: async () => ({ caller: { kind: 'session', sessionId: 's1', starterDepth: 0, turnDepth: 0 }, initiator: 'user',
        baseline: { machineId: 'original-machine', directory: '/repo' }, roles: {}, ledSubtreeSessionIds: ['destination'], workDepthLimit: 4,
        callerPermissionCeiling: 'yolo' }),
      sessionSendMessage: async ({ context, signal, localId, message }) => {
        // The approved send and, for a deferred Ask, the result for the asking Session both cross here.
        if (approverLeaves) {
          ingress.cancelTransportRequest('approver-request');
          await Promise.resolve();
          context?.signal?.throwIfAborted();
          signal?.throwIfAborted();
          if (localId?.startsWith('approval-result:')) {
            reported.push(message);
            return { status: 'accepted', localId };
          }
        }
        expect(context?.runtimeAccountId).toBe('bot-owner');
        return { status: 'accepted', localId: 'same-bot-effect' };
      },
    }));
    const ingress = new RpcHandlerManager({ scopePrefix: 'original-machine', encryptionMode: 'plain', logger: () => {},
      resolveSessionDecisionContext: async () => ({ content: { mode: 'plain' }, isCurrent: async () => true }) });
    // The Bot's computer runs its executor as the Bot's own Account.
    registerApprovalRpcHandlers({ rpcHandlerManager: ingress, actionExecutor: approverLeaves ? { ...remote,
      execute: (id, input, context) => remote.execute(id, input, { ...context, runtimeAccountId: 'bot-owner',
        serverId: homeId, serverIdentityId: 'srv_approval_home' }) } : remote });
    // Only the authenticated relay is replaced; all receiving admission,
    // registration, Action orchestration and persistence readers remain real.
    decisionReceiver = params => ingress.handleRequest({ method: 's1:' + RPC_METHODS.APPROVAL_REQUEST_DECIDE,
      ...(approverLeaves ? { requestId: 'approver-request' } : {}),
      params, callerAuthority: 'present_user', authorization: { kind: 'session.permission.respond', sessionId: 's1',
        authentication: { tokenEpoch: 1 }, actor: { kind: 'accountUser', accountId: 'account-a', relationship: 'sharedApprover' } } });
    const settled = await executor.execute('approval.request.decide', { artifactId: 'requester-preview', decision }, { surface, serverId: homeId });
    expect(settled, JSON.stringify(settled)).toMatchObject(approvalUnavailable
      ? { ok: false, errorCode: 'approval_context_unavailable' }
      : { ok: true, result: { status: decision === 'approve' ? 'executed' : decision === 'reject' ? 'rejected' : 'canceled' } });
    expect(outgoing).toEqual([expect.objectContaining({ method: 's1:' + RPC_METHODS.APPROVAL_REQUEST_DECIDE,
      params: { artifactId: 'requester-preview', sessionId: 's1', decision,
        ...(surface === 'voice' ? { decisionSource: 'voice' } : {}) } })]);
    expect(homes.artifacts(homeId).readPlainBody('requester-preview')).toBe(originalBody);
    expect(homes.requestsFor('/v1/artifacts/requester-preview')).toHaveLength(1);
    expect(remoteStored.executionOriginV1).toEqual(executionOriginV1);
    expect(remoteStored.requesterConfirmation).toEqual(requesterConfirmation);
    if (approverLeaves) {
      expect(remoteStored).toMatchObject({ status: 'executed', execution: { ok: true }, delivery: { status: 'accepted' } });
      expect(reported.map(message => JSON.parse(message))).toEqual([expect.objectContaining({ artifactId: 'requester-preview',
        actionId, status: 'executed' })]);
    }
    if (approvalUnavailable) {
      expect(remoteStored).toEqual(request);
    } else if (decision === 'cancel') {
      expect(remoteStored.decision).toBeUndefined();
    } else {
      expect(remoteStored.decision).toMatchObject({ kind: decision, decidingAccountId: 'account-a',
        ...(surface === 'voice' ? { decidedVia: 'voice' } : {}) });
      if (surface === 'ui') expect(remoteStored.decision).not.toHaveProperty('decidedVia');
    }
  });
});


it('delivers browser consent through the real live CLI origin and returns its execution receipt', async () => {
  const artifactId = 'live-cli-account-connect';
  const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, actionId: 'connectedServices.authentication.beginReconnect',
    actionArgs: { account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'profile' } },
    summary: 'Review', approval: { flow: 'blocking', result: 'required' },
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
      serverId: 'cli-profile', serverIdentityId: 'srv_approval_home', accountId: 'account-a',
      actionId: 'connectedServices.authentication.beginReconnect', requestId: 'live-connect-request' },
  });
  const { captureLazyActionAccountContext } = await import('../../../../ui/sources/sync/ops/actions/actionAccountContext');
  const { replayLiveCliApproval } = await import('../../../../ui/sources/sync/ops/actions/liveCliApprovalReplay');
  const account = await captureLazyActionAccountContext(homeId);
  const token = homes.findByServerUrl('https://requester-approval.test')!.token;
  let executed = false;
  const origin = createLiveCliApprovalOrigin({ token, accountId: 'account-a', serverUrl: 'https://requester-approval.test',
    decide: async input => {
      expect(input).toMatchObject({ artifactId, decision: 'approve' });
      executed = true;
      return { ok: true, result: { status: 'executed', operationId: 'operation-live-connect' } };
    } });
  await origin.run({ surface: 'cli', authority: 'account_automation' }, async () => {
    await origin.publish({ request }, async () => ({ artifactId }));
    origin.waiterReady(artifactId);
    expect(await replayLiveCliApproval({ account, artifactId, request, decision: 'approve',
      context: { surface: 'ui', authority: 'present_user' } })).toMatchObject({ ok: true,
        result: { status: 'executed', operationId: 'operation-live-connect' } });
    expect(executed).toBe(true);
    expect(outgoing).toHaveLength(1);
  });
});
