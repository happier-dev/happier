import { randomBytes, randomUUID } from 'node:crypto';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { createActionExecutor, DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1, FeaturesResponseSchema } from '@happier-dev/protocol';
import { EXECUTION_RUN_GET_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isRecord } from '@happier-dev/protocol/common/records';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/rpc/socket';
import { resolveSocketRpcSameAccountSessionAuthorizationV1 } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { WorkflowRunBirthV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows';
import {
  SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2, SessionPendingExecutionRunMaterializeNextResponseV2Schema,
  SessionPendingExecutionRunEnqueueByMachineRequestV2Schema,
} from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { io } from 'socket.io-client';
import { expect, it, onTestFinished, vi } from 'vitest';

import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { createExecutionRunBridgeRuntime } from '@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime';
import { createRetainedPendingHome } from '@/agent/runtime/bridges/executionRun/testkit/retainedPendingHome';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createNativeSessionBoundary, createVoiceSessionRuntimeThroughNativeFactory } from '@/agent/runtime/bridges/executionRun/testkit/nativeSessionContext';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { captureProcessBirthWitness } from '@/daemon/processIdentity';
import { keepScopedSessionStoppedByPerson, readKeptScopedSession, removeSessionMarker, writeSessionMarker } from '@/daemon/sessionRegistry';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { createWorkflowActionContextResolver } from '@/daemon/workflows/workflowActionContext';
import { createWorkflowRunMachineTransport } from '@/daemon/workflows/workflowMachineTransport';
import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '@/daemon/workflows/workflowCoordinator.testkit';
import { bindHeldWorkflowRun } from '@/persistence';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { projectDaemonSpawnUnavailable } from '@/session/shared/spawnSessionContract';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCapabilitiesService } from '@/capabilities/service';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { enableLocalSessionRpcCalls, registerLocalSessionRpcTarget } from '@/session/transport/rpc/localSessionRpcChannel';
import { createApiSessionSocketStub, resolveApiSessionSocketDefaultAck } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createEncryptedSessionContentFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { registerExecutionRunActionRpcHandlers } from './actionRpcRegistration';
import { createExecutionRunRpcActionExecutor } from './dispatchExecutionRunRpcAction';

vi.mock('@/subprocess/supervision/processCustody', async importOriginal => ({
  ...await importOriginal<typeof import('@/subprocess/supervision/processCustody')>(),
  resolveProcessCustodyPeerIdentityExecutable: () => '/fixture/peer-identity',
  observeLocalIpcPeerIdentity: async () => ({ pid: process.pid, uid: process.getuid?.() ?? null }),
}));
vi.mock('@/agent/runtime/bridges/executionRun/createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: vi.fn(),
}));
vi.mock('socket.io-client', async importOriginal => ({
  ...await importOriginal<typeof import('socket.io-client')>(), io: vi.fn(),
}));

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

const serverId = 'home';
const serverIdentityId = 'srv_workflow';
const serverHttpBaseUrl = 'https://home.test';
const machineId = 'machine';
const workflowPreset = {
  id: 'admitted-workflow-preset', name: 'A’s shared Preset',
  environmentVariables: [{ name: 'WORK_MODE', value: 'workflow-admitted' }],
  createdAt: 1, updatedAt: 1, version: '1.0.0', isBuiltIn: false,
};
const backendTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } as const;

it.each(([
  { accountId: 'owner', role: 'manage', sessionOwner: 'owner', principal: 'host', encryptionMode: 'plain', keptBy: null, allowed: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'host', encryptionMode: 'plain', keptBy: null, allowed: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'session', encryptionMode: 'plain', keptBy: null, allowed: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'owner', principal: 'host', encryptionMode: 'plain', keptBy: null, allowed: false },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'host', encryptionMode: 'e2ee', keptBy: 'guest', allowed: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'host', encryptionMode: 'e2ee', keptBy: 'guest', allowed: true, withWorkflowPreset: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'session', encryptionMode: 'e2ee', keptBy: 'guest', allowed: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'host', encryptionMode: 'e2ee', keptBy: null, allowed: false },
  { accountId: 'other-guest', role: 'use', sessionOwner: 'guest', principal: 'host', encryptionMode: 'e2ee', keptBy: 'guest', allowed: false },
  { accountId: 'other-guest', role: 'use', sessionOwner: 'guest', principal: 'host', encryptionMode: 'e2ee', keptBy: 'guest', allowed: false, withWorkflowPreset: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'session', encryptionMode: 'e2ee', keptBy: 'guest', allowed: true, ended: true },
  { accountId: 'other-guest', role: 'use', sessionOwner: 'guest', principal: 'host', encryptionMode: 'e2ee', keptBy: 'guest', allowed: false, ended: true },
  { accountId: 'owner', role: 'manage', sessionOwner: 'owner', principal: 'host', encryptionMode: 'plain', keptBy: null, allowed: false, stopped: true },
  { accountId: 'guest', role: 'use', sessionOwner: 'guest', principal: 'host', encryptionMode: 'e2ee', keptBy: 'guest', allowed: false, stopped: true },
] as const).map(row => ({ ...row, stopped: 'stopped' in row, ended: 'ended' in row, withWorkflowPreset: 'withWorkflowPreset' in row })))('$accountId’s claimed $principal Workflow in a $sessionOwner Session ($encryptionMode, kept by $keptBy, stopped: $stopped, ended: $ended, Workflow Preset: $withWorkflowPreset)', async ({
  accountId, role, sessionOwner, principal, encryptionMode, keptBy, allowed, stopped, ended, withWorkflowPreset,
}) => {
  const sessionId = randomUUID();
  const runId = randomUUID();
  const tokenFor = (id: string) => `h.${Buffer.from(JSON.stringify({
    sub: id, extras: { provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } },
  })).toString('base64url')}.s`;
  const token = tokenFor(accountId);
  const sessionEncryption = encryptionMode === 'e2ee'
    ? { encryptionMode, encryptionKey: new Uint8Array(32).fill(44), encryptionVariant: 'dataKey' as const }
    : { encryptionMode };
  const signIn = { token, encryption: null };
  const contentRoot = new Uint8Array(32).fill(8);
  const runDataKey = randomBytes(32);
  // The sealed Workflow birth is the boundary here. The claimed Machine receives a
  // named Session key and launch facts, without the guest's private Account material.
  const credentials = sessionEncryption.encryptionMode === 'e2ee' ? bindHeldWorkflowRun(signIn, {
    runId,
    birth: WorkflowRunBirthV1Schema.parse({
      runDataKey: runDataKey.toString('base64'),
      ...(withWorkflowPreset ? { launchProfiles: [workflowPreset] } : {}),
      namedSessions: [{ sessionId, dataKey: Buffer.from(sessionEncryption.encryptionKey).toString('base64') }],
      dataEncryptionKey: Buffer.from(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run',
        contentRoot, dataKey: runDataKey, randomBytes })).toString('base64'),
      launchFacts: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1,
        workDepthLimit: 4, allowLists: DEFAULT_SESSION_AGENT_START_ALLOW_LISTS_V1 },
    }),
  }) : signIn;
  const transcript = new Map<string, ReturnType<Parameters<typeof createRetainedPendingHome>[0]['commit']>>();
  let directory = '/project';
  let active = !stopped && !ended;
  const wakeRequests: string[] = [];
  let pendingHome: ReturnType<typeof createRetainedPendingHome>;
  const home = await createProjectSessionRuntimeFixture({
    accountId, credentials, storeTerminalSignIn: encryptionMode === 'plain', serverId, serverUrl: serverHttpBaseUrl,
    homeServerIdentityId: serverIdentityId, machineAccess: { custodianAccountId: 'owner', role,
      ...(encryptionMode === 'e2ee' ? { admitted: true } : {}) },
    homeFeatures: FeaturesResponseSchema.parse({ features: {}, capabilities: {
      serverIdentity: { serverIdentityId }, session: {
        pendingInput: { protocolVersion: 3 }, runtimeActivity: { protocolVersion: 2 }, publisherAuthority: { protocolVersion: 1 },
      },
    } }),
    readAdditionalHttpResponse: async url => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: encryptionMode, updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: encryptionMode }) };
      }
      if (path === `/v2/sessions/${sessionId}`) {
        const metadata = createTestMetadata({ machineId, path: directory, ...(stopped && encryptionMode === 'plain' ? {
          sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 100 },
        } : {}) });
        const content = encryptionMode === 'e2ee'
          ? createEncryptedSessionContentFixture({ sessionId, metadata,
            machineKey: new Uint8Array(32).fill(7), contentRoot, keyMadeByAccount: true })
          : { encryptionMode, metadata: JSON.stringify(metadata) };
        return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, active,
          ...(ended ? { computerMachineBinding: { homeId: serverIdentityId, machineId } } : {}),
          activeAt: Date.now(), ...content }) } };
      }
      if (ended && path === `/v2/sessions/${sessionId}/pending`) {
        return { status: 200, data: { pending: [] } };
      }
      const transcriptPrefix = `/v2/sessions/${sessionId}/messages/by-local-id/`;
      if (path.startsWith(transcriptPrefix)) {
        const message = transcript.get(decodeURIComponent(path.slice(transcriptPrefix.length)));
        if (message) return { status: 200, data: { message } };
        throw new AxiosError('Message not found', AxiosError.ERR_BAD_REQUEST, undefined, undefined, {
          status: 404, statusText: 'Not Found', data: { error: 'Message not found' }, headers: {},
          config: { headers: new AxiosHeaders() },
        });
      }
      const prefix = `/v2/sessions/${sessionId}/execution-runs/`;
      if (path.startsWith(prefix) && path.endsWith('/pending')) {
        const runId = decodeURIComponent(path.slice(prefix.length, -'/pending'.length));
        return { status: 200, data: { recipient: { kind: 'execution_run', runId }, pending: pendingHome.readRows(runId) } };
      }
      return undefined;
    },
  });
  directory = home.directory;
  const { installationId } = home.installation;
  if (keptBy) {
    const trackingKey = legacyPidSessionTrackingKey(process.pid);
    await writeSessionMarker({ trackingKey, pid: process.pid, happySessionId: sessionId,
      metadata: createTestMetadata({ machineId, path: directory }),
      ...(stopped ? { respawn: { version: 1, directory, backendTarget: { kind: 'backend', backendId: 'opencode', sourceKind: 'built_in' } } } : {}),
      ...(ended ? { respawn: { version: 1, directory, agentTarget: backendTarget, vendorResumeId: 'existing-agent-conversation' } } : {}),
      scopedSessionRequester: { homeServerIdentityId: serverIdentityId,
        attribution: { serverId, accountId: keptBy, machineId, installationId },
        ...(stopped || ended ? { start: { v: 1, token: 'signed-start', binding: {
          actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: 'e2ee', accountId: keptBy, custodianAccountId: 'owner', serverIdentityId,
          machineId, installationId, requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43),
          restrictedTarget: true, target: { kind: 'machine', machineId },
        } } } : {}) } });
    if (stopped) {
      await keepScopedSessionStoppedByPerson(sessionId);
      await removeSessionMarker(trackingKey);
      expect((await readKeptScopedSession(sessionId))?.personStoppedAt).toEqual(expect.any(Number));
    } else if (ended) {
      await removeSessionMarker(trackingKey);
      expect(await readKeptScopedSession(sessionId)).toMatchObject({ conversationId: 'existing-agent-conversation' });
    } else {
      onTestFinished(() => removeSessionMarker(trackingKey));
    }
  }
  const machineInputs = new Set<string>();
  const admittedTarget = { homeId: serverIdentityId, accountId: sessionOwner, sessionId, machineId, installationId };
  let socket: ReturnType<typeof createApiSessionSocketStub>;
  pendingHome = createRetainedPendingHome({
    sessionId, authorAccountId: sessionOwner,
    inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: sessionOwner, sessionRelationship: 'owner', admittedTarget },
    onEnqueued: (runId, pendingVersion) => socket.trigger('update', {
      id: `pending-${pendingVersion}`, seq: pendingVersion, createdAt: 1,
      body: { t: 'pending-changed', sid: sessionId, recipient: { kind: 'execution_run', runId },
        pendingCount: 1, pendingBlockedCount: 0, pendingVersion },
    }),
    commit: ({ localId, content, deliveryResolution }) => {
      const seq = transcript.size + 1;
      const message = { id: `message-${seq}`, seq, localId, content,
        ...(deliveryResolution ? { deliveryResolution } : {}), createdAt: 1, updatedAt: 1 };
      transcript.set(localId, message);
      return message;
    },
  });
  socket = createApiSessionSocketStub({ emitWithAck: (event, raw) => {
    const answer = pendingHome.answer(event, raw);
    if (event === SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2) {
      const claim = SessionPendingExecutionRunMaterializeNextResponseV2Schema.parse(answer);
      if (claim.ok && claim.didMaterialize && machineInputs.has(claim.message.localId)) {
        return { ...claim, message: { ...claim.message,
          inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine', admittedTarget },
        } };
      }
    }
    return answer ?? resolveApiSessionSocketDefaultAck(event, raw);
  } });
  const pendingPost = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    const prefix = `/v2/sessions/${sessionId}/execution-runs/`;
    const path = new URL(url, serverHttpBaseUrl).pathname;
    if (ended && path === `/v2/sessions/${sessionId}/pending`) {
      // The Home endpoint and the process wake are the boundaries. The Workflow must
      // ask under the requester’s Account before the attached Run can use the runner.
      expect(config?.headers?.Authorization).toBe(`Bearer ${tokenFor(sessionOwner)}`);
      expect(body).toMatchObject({ automatedInput: true, resumeWhenAvailable: true, ciphertext: expect.any(String) });
      wakeRequests.push(body.localId);
      active = true;
      return { status: 200, data: { didWrite: true, message: { localId: body.localId } } };
    }
    if (!path.startsWith(prefix) || !path.endsWith('/pending')) throw new Error(`Unexpected Home write: ${path}`);
    const runId = decodeURIComponent(path.slice(prefix.length, -'/pending'.length));
    return { status: 200, data: pendingHome.enqueue(runId, body) };
  });
  onTestFinished(() => pendingPost.mockRestore());
  const sessionCredentials = { token: tokenFor(sessionOwner), encryption: null };
  const submitPending: NonNullable<Parameters<typeof createCliActionDeps>[0]['machineAdmissionTransport']> = async request => {
    const input = SessionPendingExecutionRunEnqueueByMachineRequestV2Schema.parse(request);
    machineInputs.add(input.localId);
    expect(input).toMatchObject({ sessionId, targetMachineId: machineId });
    pendingHome.admit(input.recipient.runId, input);
    return { status: 'accepted', localId: input.localId };
  };
  const session = new ApiSessionClient(encryptionMode === 'e2ee' ? tokenFor('owner') : sessionCredentials.token, {
    ...createPlainSessionFixture({ id: sessionId, metadata: createTestMetadata({ machineId, path: directory }) }),
    ...sessionEncryption,
  }, {
    localMachineId: machineId,
    machineAdmissionTransport: submitPending,
    durableMutationDeliveryInitiallyActive: false,
    ...(encryptionMode === 'e2ee' ? {
      metadataAuthority: { kind: 'shared_editor' },
      runtimePrincipalAccountId: sessionOwner,
      runtimePrincipalCredentials: { ...sessionCredentials, requesterSessionCredentialScope: {
        serverId, serverHttpBaseUrl, requesterSession: { sessionId, homeServerIdentityId: serverIdentityId,
          attribution: { serverId, accountId: sessionOwner, machineId, installationId } },
      } },
    } : { metadataAuthority: { kind: 'owner', credentials: sessionCredentials } }),
    transport: {
      serverId, serverUrl: serverHttpBaseUrl,
      createSessionSocketTransport: () => ({
        socket: socket as unknown as ReturnType<typeof import('@/api/session/sockets').createSessionScopedSocketConnection>['socket'],
        transport: createSocketTransportAdapter(socket),
      }),
      createAccountUpdatesSocket: () => createApiSessionSocketStub(),
    },
  });
  const replies: Array<{ text: string; turnId: unknown }> = [];
  // Capture what the Run publishes to Home after durable acceptance of each input.
  vi.spyOn(session, 'enqueueAgentMessageCommitted').mockImplementation(async (_provider, body, options) => {
    if (body.type === 'message') replies.push({ text: body.message, turnId: options?.meta?.runtimeTurnId });
    return { persisted: true, delivered: true };
  });
  const sessionContractReady = new Promise<void>(resolve => session.once('session-sync-server-contract', resolve));
  await session.disposeExecutionRuns();
  onTestFinished(() => session.close());
  const capabilities = createCapabilitiesService({
    capabilities: [executionRunsCapability],
    checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
    buildContext: async () => { throw new Error('Effectful capability discovery is unavailable'); },
  });
  const claimed = createWorkflowRunMachineTransport({
    runId, credentials, requesterWorkAttributionV1: home.bootstrap.attribution,
    machineAdmission: { machineId, installationId, actorAccountId: accountId, custodianAccountId: 'owner', role, encryptionMode },
    boundary: { serverId, serverHttpBaseUrl, happyHomeDir: directory, getObservedServerIdentityId: () => serverIdentityId },
    isCurrent: async () => home.isHomeCurrent(),
    signal: home.signal,
    transport: { machineId, invoke: async method => {
      if (method === RPC_METHODS.CAPABILITIES_DESCRIBE) return capabilities.describe();
      if (stopped && encryptionMode === 'e2ee') {
        return projectDaemonSpawnUnavailable('authority_unavailable', 'Automatic Session resume authority unavailable');
      }
      throw new Error('No Machine hop for this attached Start');
    } },
  });
  onTestFinished(() => claimed.dispose());

  const native = createNativeSessionBoundary();
  vi.mocked(createExecutionRunBridgeRuntime).mockImplementation(runtimeOptions => createVoiceSessionRuntimeThroughNativeFactory({
    runtime: { sessions: { open: native.open } },
    capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: false },
    modelId: 'native-default',
    session,
    runtimeOptions,
  }));
  const permissionHandler = new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Workflow fixture]' });
  const manager = new ExecutionRunHostBridge({
    parentProvider: 'opencode', cwd: directory, sendAcp: async () => {}, machineId, runtimeAccountId: sessionOwner,
    sessionInteractionHost: { session, machineId, permissionHandler, readAppliedChildSelection: async () => ({
      status: 'applied', backendTarget, modelId: null, connectedServices: null,
    }) },
  });
  onTestFinished(session.subscribeExecutionRunPendingTarget(id => manager.reconcilePendingExecutionRunTarget(id)));
  onTestFinished(() => manager.dispose());
  const rpc = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: machineId,
    ...sessionEncryption, logger: () => {} });
  registerExecutionRunActionRpcHandlers(rpc, {
    executor: createExecutionRunRpcActionExecutor({
      manager, context: { sessionId, cwd: directory, machineId, serverId, runtimeAccountId: sessionOwner,
        readHomeServerIdentityId: () => serverIdentityId },
      policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      isExecutionRunsEnabled: () => true,
    }),
    defaultSessionId: sessionId, machineId, serverId,
  });
  if (encryptionMode === 'e2ee') {
    // The protected runner only takes admitted starts locally. Home forwards the owner's encrypted reads.
    vi.mocked(io).mockImplementation((_url, options) => {
      expect(options?.auth).toMatchObject({ token: sessionCredentials.token });
      return createApiSessionSocketStub({ emitWithAck: async (event, packet) => {
        if (event !== SOCKET_RPC_EVENTS.CALL || !isRecord(packet) || typeof packet.method !== 'string'
          || !packet.method.startsWith(`${sessionId}:`)) throw new Error('Unexpected Home RPC');
        const method = packet.method;
        const authorization = resolveSocketRpcSameAccountSessionAuthorizationV1(method.slice(sessionId.length + 1), sessionId);
        if (!authorization) throw new Error('Expected owner Session read');
        const result = await rpc.handleRequest({ method, params: packet.params, authorization,
          callerAuthority: 'account_automation' }, undefined, 'authenticated_home_socket');
        return { ok: true, result };
      } }) as unknown as ReturnType<typeof io>;
    });
    onTestFinished(() => vi.mocked(io).mockReset());
  }
  enableLocalSessionRpcCalls();
  const daemonBirth = await captureProcessBirthWitness(process.pid);
  expect(daemonBirth).not.toBeNull();
  const retire = await registerLocalSessionRpcTarget({
    sessionId, credentialToken: tokenFor(sessionOwner), readTrustedCaller: async () => daemonBirth,
    ...(encryptionMode === 'e2ee' ? { rpcCalls: false, admittedStarts: true } as const : {}),
    handleRequest: (request, context) => rpc.handleRequest(request, undefined, 'local_session_channel', context),
    cancelRequest: requestId => rpc.cancelTransportRequest(requestId),
    keepStopReason: () => { throw new Error('No Stop requested'); },
    readLiveWork: async () => ({ session: 'settled', input: 'settled' }),
  });
  onTestFinished(retire);

  const resolveContext = createWorkflowActionContextResolver(async () => ({
    agentStartPolicySnapshot: { policy: DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1, workDepthLimit: 4,
      allowLists: { allowedRoleIds: null, allowedAgentTargetKeys: null } },
  }) as Awaited<ReturnType<Parameters<typeof createWorkflowActionContextResolver>[0]>>,
  home.bootstrap.attribution, claimed.resolveActionRequesterContext);
  const originSessionId = principal === 'session' ? sessionId : undefined;
  const deps = createCliActionDeps({ credentials, token, sessionId: 'cli-global', serverId, serverIdentityId,
    serverHttpBaseUrl, machineId, machineAdmissionTransport: submitPending, machineActionDirectTargetTransport: claimed.transport });
  const literal = <T>(value: T) => ({ kind: 'literal' as const, value });
  const start = {
    sessionId, intent: 'agent', backendTarget,
    ...(withWorkflowPreset ? { presetId: workflowPreset.id } : {}),
    instructions: 'Reply with a marker', notifyParentOnCompletion: false, permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
  };
  const messages = ['first round marker', 'second round marker'];
  const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: {}, blocks: [
    { kind: 'action', id: 'start', actionId: EXECUTION_RUN_START_ACTION_ID_V1,
      input: Object.fromEntries(Object.entries(start).map(([field, value]) => [field, literal(value)])) },
    { kind: 'loop', id: 'rounds', repetition: {
      kind: 'items', execution: 'sequential', failurePolicy: 'fail_stop', items: literal(messages),
    }, body: [
      { kind: 'action', id: 'send', actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: {
        sessionId: literal(sessionId),
        recipient: { kind: 'object', fields: {
          kind: literal('execution_run'),
          runId: { kind: 'result', producer: { blockId: 'start', scope: { kind: 'outer', levels: 1 } }, path: ['runId'] },
        } },
        message: { kind: 'item', field: 'value' },
      } },
      { kind: 'action', id: 'reply', actionId: EXECUTION_RUN_GET_ACTION_ID_V1, input: {
        sessionId: literal(sessionId),
        runId: { kind: 'result', producer: { blockId: 'start', scope: { kind: 'outer', levels: 1 } }, path: ['runId'] },
        waitForInputId: { kind: 'result', producer: { blockId: 'send', scope: { kind: 'current' } }, path: ['localId'] },
      } },
    ] },
  ] };
  const store = createInMemoryWorkflowCoordinatorStore();
  const coordinator = createTestWorkflowCoordinator({
    store, resolveWorkspace: async () => ({ ok: true, workspace: { machineId, directory, checkoutRootPath: directory } }),
    executeStep: async () => { throw new Error('This Workflow uses Run Actions'); },
    action: { executor: createActionExecutor(deps), buildContext: resolveContext,
      observeRun: async () => { throw new Error('The kept Run does not need to end'); } },
  });
  await sessionContractReady;
  await session.activateDurableMutationDelivery();
  const running = coordinator.run({ runId, definition, inputs: {}, executionTarget: { kind: 'session' },
    ...(originSessionId ? { originSessionId, origin: { kind: 'direct', originSessionId, actionRequestAttributionV1: {
      requestRef: randomUUID(), requester: { serverId: serverIdentityId, accountId },
      persona: { serverId: serverIdentityId, sessionId }, origin: null,
    } } } : {}),
    authorization: { principal: originSessionId ? { kind: 'session', sessionId: originSessionId } : { kind: 'host' },
      admittedPermissionCeiling: 'default' } });
  const actionRows = () => store.list().filter(row => row.blockKind === 'action');
  if (allowed) {
    const terminated = running.then(({ state }) => {
      throw new Error(JSON.stringify({ state, actions: actionRows().map(({ blockId, lifecycle, reason, reasonMessage }) =>
        ({ blockId, lifecycle, reason, reasonMessage })) }));
    });
    for (const [index, marker] of [start.instructions, ...messages].entries()) {
      await Promise.race([terminated, vi.waitFor(() => expect(native.inputs, marker).toHaveLength(index + 1), { timeout: 5000 })]);
      expect(native.inputs[index]).toMatchObject({ input: { text: expect.stringContaining(marker) } });
      const { turnId } = native.inputs[index]!.delivery;
      native.complete(marker);
      await vi.waitFor(() => expect(replies).toContainEqual({ text: marker, turnId }), { timeout: 5000 });
    }
  }
  const result = await running;
  const actions = actionRows();
  if (ended) expect(wakeRequests).toHaveLength(allowed ? 1 : 0);
  if (!allowed) {
    expect(actions).toMatchObject([stopped
      ? { blockId: 'start', reason: 'held_by_person', reasonMessage: expect.stringMatching(/stopped.*resume/i) }
      : { blockId: 'start', reason: encryptionMode === 'e2ee' ? 'target_not_local' : 'execution_run_target_unavailable' }]);
    expect(manager.listPublic()).toEqual([]);
    expect(native.opens).toEqual([]);
    expect(native.inputs).toEqual([]);
  } else {
    expect(result, JSON.stringify(actions.map(({ blockId, lifecycle, reason, reasonMessage }) => ({ blockId, lifecycle, reason, reasonMessage })))).toMatchObject({ state: 'succeeded' });
    expect(actions.map(({ blockId, lifecycle }) => [blockId, lifecycle])).toEqual([
      ['start', 'completed'], ['send', 'completed'], ['reply', 'completed'], ['send', 'completed'], ['reply', 'completed'],
    ]);
    expect(actions.filter(row => row.blockId === 'reply').map(row => row.result)).toMatchObject(messages.map(marker => ({
      latestToolResult: marker,
      run: { inputTurns: { last: { state: 'completed', result: { kind: 'text', value: marker } } } },
    })));
    expect(native.opens).toHaveLength(1);
    expect(new Set(native.inputs.map(input => input.delivery.turnId)).size).toBe(3);
    expect(vi.mocked(createExecutionRunBridgeRuntime).mock.lastCall?.[0].connectedServices)
      .toBe(encryptionMode === 'e2ee' ? null : undefined);
    if (withWorkflowPreset) {
      expect(vi.mocked(createExecutionRunBridgeRuntime).mock.lastCall?.[0]).toMatchObject({
        presetId: workflowPreset.id, broughtPreset: workflowPreset,
      });
    }
    const [run] = manager.listPublic();
    expect(run && manager.get(run.runId)?.nativeRequester).toEqual({
      kind: 'isolated', separationRequired: accountId !== 'owner', requester: { serverId: serverIdentityId, accountId, machineId, installationId },
    });
  }
});
