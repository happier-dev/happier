import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import '@/testkit/http/vendorNetworkGuard';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { Agent, request as httpRequest } from 'node:http';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { SESSION_RPC_METHODS, RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { createProjectAccountRowReaderV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { ExecutionRunGetResponseSchema, sealEncryptedDataKeyEnvelopeV1, type ExecutionRunGetResponse } from '@happier-dev/protocol';
import { projectSocketRpcTargetAcknowledgementV1, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { createRequestOrigin, encodeRequestOrigin } from '@happier-dev/protocol/telemetryRequestOrigin';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { readLiveTrackedSessionRpcContext } from '@/daemon/sessionEncryption/withTrackedSessionRpc';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createSocketIoManagerStub } from '@/testkit/backends/apiSessionSocketHarness';

// Isolated Happier home: descriptors are written under the active server directory.
const testHome = vi.hoisted(() => {
  const home = `${process.env.TMPDIR ?? '/tmp'}/happier-lsrpc-${process.pid}-${Date.now()}`;
  process.env.HAPPIER_HOME_DIR = home;
  return home;
});

/**
 * The server is the genuine network boundary here: `socket.io-client` is replaced by a relay stub
 * that counts every `rpc-call` round trip and forwards it to the Session host the way the server
 * does (Session context + caller authority stamped, target response projected into the ack).
 */
const relay = vi.hoisted(() => ({
  calls: 0,
  forward: null as null | ((payload: SocketRpcRequestPayload) => Promise<unknown>),
}));

/**
 * Peer identity is proven by the shipped native helper (SO_PEERCRED / LOCAL_PEERPID). The staged
 * binary is used when it runs on this OS; otherwise it is built from source for this platform.
 */
const peerHelper = vi.hoisted(() => ({ path: null as string | null }));
vi.mock('@/subprocess/supervision/processCustody', async (original) => ({
  ...(await original<typeof import('@/subprocess/supervision/processCustody')>()),
  resolveProcessCustodyPeerIdentityExecutable: () => peerHelper.path,
}));

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => {
    const handlers = new Map<string, Array<(...args: unknown[]) => void>>();
    const socket = {
      io: createSocketIoManagerStub(),
      connected: false,
      on(event: string, handler: (...args: unknown[]) => void) {
        handlers.set(event, [...(handlers.get(event) ?? []), handler]); return socket;
      },
      off(event: string, handler: (...args: unknown[]) => void) {
        handlers.set(event, (handlers.get(event) ?? []).filter(item => item !== handler)); return socket;
      },
      removeListener(event: string, handler: (...args: unknown[]) => void) { return socket.off(event, handler); },
      listenerCount(event: string) { return handlers.get(event)?.length ?? 0; },
      removeAllListeners() { handlers.clear(); },
      connect() {
        socket.connected = true;
        for (const handler of handlers.get('connect') ?? []) handler();
        return socket;
      },
      disconnect() { socket.connected = false; },
      close() {},
      emit(event: string, payload: unknown, callback?: (value: unknown) => void) {
        void socket.emitWithAck(event, payload).then(callback);
        return socket;
      },
      async emitWithAck(event: string, payload: unknown) {
        if (event !== 'rpc-call') return { ok: true };
        relay.calls += 1;
        if (!relay.forward) return { ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' };
        return projectSocketRpcTargetAcknowledgementV1(await relay.forward(payload as SocketRpcRequestPayload));
      },
    };
    return socket;
  }),
}));

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { createSessionRunnerRestartAdmission, prepareSessionRunnerRestartAdmission, registerSessionProviderInputAdmissionRpc, requestSessionProviderInputAdmission } from '@/agent/runtime/session/input/sessionProviderInputAdmissionRpc';
import { createSessionProviderInputConsumer } from '@/agent/runtime/session/input/sessionProviderInputConsumer';
import { callSessionRpc } from './sessionRpc';
import { callLocalSessionRunnerRestartAdmission, enableLocalSessionRpcCalls, handOverLocalSessionStopReason, readLocalSessionContentContext, readLocalSessionLiveWork, registerLocalSessionRpcTarget, registerLocalSessionTranscriptSecrets, retireGoneLocalSessionRpcHost } from './localSessionRpcChannel';
import { bindToHostedSessionScope, runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { redactTranscriptSecrets, registerSessionTranscriptSecret } from '@/api/session/client/transport/transcriptSecretRedaction';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { captureProcessBirthWitness, type ProcessBirthWitness } from '@/daemon/processIdentity';
import type { RpcLocalActionContext } from '@/api/rpc/types';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExecutionRunStartAdmissionRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import type { ExecutionRunHostBridgeContract } from '@/agent/runtime/bridges/executionRun/executionRunBridgeContract';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { requesterActionContext, type RequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createBuiltInQualifiedRefreshHarness } from '@/daemon/connectedServices/refresh/ConnectedServiceRefreshCoordinator.qualifiedRefresh.testkit';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { listSessionMarkers, removeSessionMarkerIfOwned, writeSessionMarker } from '@/daemon/sessionRegistry';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createDaemonConnectedAccountPurposeBindingRuntime } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { logger } from '@/ui/logger';
import { join, resolve as resolvePath } from 'node:path';

// This test process plays the daemon: the only caller its Session hosts admit (its published birth).
enableLocalSessionRpcCalls();
const trusted = { birth: null as ProcessBirthWitness | null, reads: 0 };
let ownBirth: ProcessBirthWitness | null = null;

function resolvePeerHelper(): string {
  const staged = resolveProcessCustodySupportExecutable(process.platform);
  if (staged) {
    try { execFileSync(staged, ['peer-identity'], { stdio: 'ignore', timeout: 10_000 }); return staged; } catch (error) {
      // A runnable helper exits non-zero without an inherited descriptor; only an unrunnable binary throws ENOEXEC/EACCES.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOEXEC' && code !== 'EACCES' && code !== 'ENOENT') return staged;
    }
  }
  const out = join(testHome, 'happier-process-custody-test');
  execFileSync('go', ['build', '-o', out, '.'], { cwd: resolvePath(__dirname, '../../../../native/processcustody'), stdio: 'ignore', timeout: 600_000 });
  return out;
}
import { EXTERNAL_ACTION_SOCKET_MIN_BUFFER_BYTES_V2 } from '@happier-dev/protocol/actions/externalActionLimits';

function token(sub: string, kind: 'account' | 'terminal' | 'api_token' | 'ephemeral_session_runner' = 'terminal',
  otherComputer?: Readonly<{ v: 1; machineId: string }>): string {
  // Canonical kind→authority pairs (AUTH_TOKEN_KIND_AUTHORITIES).
  const authority = kind === 'account' ? 'present_user'
    : kind === 'ephemeral_session_runner' ? 'session_runtime' : 'account_automation';
  const payload = Buffer.from(JSON.stringify({ sub, extras: { provenance: { v: 1, kind, authority }, ...(otherComputer ? { otherComputer } : {}) } })).toString('base64url');
  return `h.${payload}.s`;
}

const key = new Uint8Array(randomBytes(32));
const ctx = { encryptionKey: key, encryptionVariant: 'legacy' as const };
const SESSION = 'sess-local-1';
const OWNER = token('acct-owner');

function createHost(sessionId = SESSION) {
  const manager = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session', localMachineId: 'machine-1',
    encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'legacy', logger: () => {} });
  const seen: Array<Readonly<{ method: string; callerAuthority: unknown; authorization: unknown; contentMode: unknown; params: unknown; aborted: () => boolean }>> = [];
  let release: (() => void) | null = null;
  const handler = (method: string) => async (params: unknown, context: any) => {
    seen.push({ method, callerAuthority: context?.callerAuthority, authorization: context?.authorization,
      contentMode: context?.contentMode, params, aborted: () => context?.signal?.aborted === true });
    if ((params as { hold?: boolean } | null)?.hold) await new Promise<void>(resolve => { release = resolve; context.signal.addEventListener('abort', () => resolve()); });
    return { runs: [], echoed: params };
  };
  manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, handler(SESSION_RPC_METHODS.EXECUTION_RUN_LIST));
  manager.registerHandler(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1,
    handler(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1));
  manager.registerHandler(SESSION_RPC_METHODS.SESSION_COMPACT, handler(SESSION_RPC_METHODS.SESSION_COMPACT));
  manager.registerHandler(SESSION_RPC_METHODS.SESSION_MANAGED_SERVICES_CUSTODY_V1, handler(SESSION_RPC_METHODS.SESSION_MANAGED_SERVICES_CUSTODY_V1));
  manager.registerHandler(RPC_METHODS.SESSION_PERMISSION_RESPOND, handler(RPC_METHODS.SESSION_PERMISSION_RESPOND));
  relay.forward = payload => manager.handleRequest({ ...payload, callerAuthority: 'present_user' });
  return { manager, seen, release: () => release?.() };
}

async function host(sessionId = SESSION, credentialToken = OWNER) {
  const created = createHost(sessionId);
  const retire = await registerLocalSessionRpcTarget({ sessionId, credentialToken,
    handleRequest: (request, localActionContext) => created.manager.handleRequest(request, undefined, 'local_session_channel', localActionContext),
    cancelRequest: requestId => created.manager.cancelTransportRequest(requestId),
    readTrustedCaller: async () => { trusted.reads += 1; return trusted.birth; },
    keepStopReason: () => { throw new Error('No Stop was requested'); },
    readLiveWork: async () => ({ session: 'settled', input: 'settled' }) });
  return { ...created, retire };
}

const call = (method: string, request: unknown = { probe: 1 }, extra: Partial<Parameters<typeof callSessionRpc>[0]> = {}) =>
  callSessionRpc({ token: OWNER, sessionId: SESSION, method, request, mode: 'e2ee', ctx, ...extra } as Parameters<typeof callSessionRpc>[0]);

describe('same-machine Session RPC channel (callSessionRpc router)', () => {
  beforeAll(async () => {
    peerHelper.path = resolvePeerHelper();
    ownBirth = await captureProcessBirthWitness(process.pid);
    expect(ownBirth).not.toBeNull();
    trusted.birth = ownBirth;
  }, 600_000);
  afterEach(() => { trusted.birth = ownBirth; });

  it.each([{ mode: 'plain', ctx: null }, { mode: 'e2ee', ctx }] as const)(
    'reads the live runner content mode after adopting its Session without retained context ($mode)', async crypto => {
      const created = createHost();
      const retire = await registerLocalSessionRpcTarget({
        sessionId: SESSION, credentialToken: OWNER,
        handleRequest: request => created.manager.handleRequest(request),
        cancelRequest: requestId => created.manager.cancelTransportRequest(requestId),
        readTrustedCaller: async () => trusted.birth,
        readContentContext: () => crypto,
      });
      const read = { sessionId: SESSION, accountId: 'acct-owner', expectedHostPid: process.pid };
      const adopted = {
        tracked: { trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, happySessionId: SESSION,
          startedBy: 'daemon' as const },
        credentials: { token: OWNER, encryption: null },
        custodianAccountId: 'acct-owner', machineId: 'machine-1', serverId: 'home',
        serverHttpBaseUrl: 'http://127.0.0.1:65530', isTrackedCurrent: () => true,
      };
      try {
        expect(await readLiveTrackedSessionRpcContext(adopted)).toEqual(crypto);
        expect(await readLocalSessionContentContext({ ...read, expectedHostPid: process.pid + 1 })).toBeNull();
      } finally {
        await retire();
      }
      expect(await readLiveTrackedSessionRpcContext(adopted)).toBeNull();
    },
  );

  it.each(['Workflow leaf', 'present-person Review'] as const)(
    'retains admitted execution-run facts only on the daemon-authenticated local Session hop (%s)', async caller => {
    const person = token('acct-owner', 'account');
    const live = await host(SESSION, person);
    // The loaded attached Review carried a present person's private context
    // without Agent subtree depth. Depth is policy data, not start admission.
    const admitted: RpcLocalActionContext = caller === 'present-person Review' ? {
      surface: 'cli', authority: 'present_user', actionRequestId: 'root-review', callerPermissionMode: 'read_only',
    } : {
      surface: 'agent', authority: 'account_automation', actionRequestId: 'workflow/review/0',
      actionCaller: { kind: 'workflowRun', runId: 'workflow', authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
      } },
      agentStartWorkDepth: 3, agentStartWorkspaceWrites: 'deny',
      agentStartContext: { caller: { kind: 'originless', runId: 'workflow', runDepth: 2 },
        baseline: { machineId: 'machine-1', directory: '/repo' }, ledSubtreeSessionIds: [],
        workDepthLimit: 4, roles: {}, callerPermissionCeiling: 'default' },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      callerPermissionMode: 'read_only', executionRunWorkflowRunId: 'workflow',
    };
    live.manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_START, async (params, context) => {
      const action = buildActionExecutorContextForRpc({ ...context, actionId: 'execution.run.start', defaultSessionId: SESSION });
      return { sessionId: action.defaultSessionId, admitted: context?.localActionContext, input: params,
        ...(context?.localActionContext ? { effective: { authority: action.authority, depth: action.agentStartWorkDepth,
          writes: action.agentStartWorkspaceWrites, mode: action.callerPermissionMode,
          causal: action.causalPermissionAuthority, caller: action.actionCaller, workflowRunId: action.executionRunWorkflowRunId } } : {}) };
    });
    try {
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_START, { instructions: 'Review' }, {
        token: person, localActionContext: admitted,
      })).resolves.toEqual({ sessionId: SESSION, admitted, input: { instructions: 'Review' },
        effective: caller === 'present-person Review' ? { authority: 'present_user', mode: 'read_only' }
          : { authority: 'account_automation', depth: 3, writes: 'deny', mode: 'read_only', causal: admitted.causalPermissionAuthority,
            caller: admitted.actionCaller, workflowRunId: 'workflow' } });
      expect(relay.calls).toBe(0);
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_START, { instructions: 'Review' }, {
        token: token('acct-other', 'account'), localActionContext: admitted,
      })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      expect(relay.calls).toBe(0);
      // A public request operand cannot supply the private transport context.
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_START, {
        instructions: 'Review', localActionContext: admitted,
      }, { token: person })).resolves.toEqual({ sessionId: SESSION, input: { instructions: 'Review', localActionContext: admitted } });
      expect(relay.calls).toBe(1);
    } finally { await live.retire(); }
    // Losing the private route must not spill or silently drop its admission on Home RPC.
    await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_START, { instructions: 'Review' }, {
      token: person, localActionContext: admitted,
    })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
    expect(relay.calls).toBe(1);
  });

  it("starts and waits for a guest's Run in their own Session on somebody else's computer", async () => {
    const guest = token('acct-guest', 'account');
    const admitted: RpcLocalActionContext = { surface: 'cli', authority: 'present_user', actionRequestId: 'guest-start',
      admittedSessionRunStarter: { sessionId: SESSION, accountId: 'acct-guest' } };
    const created = createHost();
    const started: unknown[] = [];
    created.manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_START, async (input, context) => {
      started.push({ input, admitted: context?.localActionContext });
      return { runId: 'run-1' };
    });
    created.manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, async (input, context) => {
      started.push({ input, admitted: context?.localActionContext });
      return { ok: true };
    });
    created.manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, async (input, context) => {
      started.push({ input, admitted: context?.localActionContext });
      return { ok: true };
    });
    created.manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, async input => {
      expect(input).toEqual({ runId: 'run-1' });
      return { status: 'succeeded' };
    });
    const retire = await registerLocalSessionRpcTarget({ sessionId: SESSION, credentialToken: guest, rpcCalls: false, admittedStarts: true,
      handleRequest: (request, localActionContext) => created.manager.handleRequest(request, undefined, 'local_session_channel', localActionContext),
      cancelRequest: requestId => created.manager.cancelTransportRequest(requestId), readTrustedCaller: async () => trusted.birth });
    try {
      const start = (extra: Partial<Parameters<typeof callSessionRpc>[0]>) =>
        call(SESSION_RPC_METHODS.EXECUTION_RUN_START, { instructions: 'Check it' }, extra);
      await expect(start({ token: guest, localActionContext: admitted })).resolves.toEqual({ runId: 'run-1' });
      expect(started).toEqual([{ input: { instructions: 'Check it' }, admitted }]);
      const wait = (extra: Partial<Parameters<typeof callSessionRpc>[0]>) =>
        call(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, { runId: 'run-1' }, extra);
      await expect(wait({ token: guest, localActionContext: admitted })).resolves.toEqual({ status: 'succeeded' });
      await expect(wait({ token: OWNER, localActionContext: admitted })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      await expect(wait({ token: guest, localActionContext: {
        ...admitted, admittedSessionRunStarter: { sessionId: SESSION, accountId: 'acct-other' },
      } })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      // A new round starts the reviewer of a Review again; no other Action of a Run starts anything.
      const act = (actionId: string, extra: Partial<Parameters<typeof callSessionRpc>[0]>) =>
        call(SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, { runId: 'run-1', actionId }, extra);
      await expect(act('review.new_round', { token: guest, localActionContext: admitted })).resolves.toEqual({ ok: true });
      expect(started.splice(1)).toEqual([{ input: { runId: 'run-1', actionId: 'review.new_round' }, admitted }]);
      await expect(act('review.triage', { token: guest, localActionContext: admitted })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      await expect(act('review.new_round', { token: OWNER, localActionContext: admitted })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      // Neither the computer's owner nor anybody else, and no other Session.
      for (const stranger of [OWNER, token('acct-other', 'account')]) {
        await expect(start({ token: stranger, localActionContext: admitted })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      }
      await expect(start({ token: guest, sessionId: 'sess-of-somebody-else', localActionContext: admitted }))
        .rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      const resume = { ...admitted, actionRequestId: 'guest-resume', authority: 'account_automation' as const, bypassApprovals: true as const };
      const ensure = (token: string, localActionContext: RpcLocalActionContext, resumeRun: boolean) =>
        call(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, { runId: 'run-1', resume: resumeRun }, { token, localActionContext });
      await expect(ensure(guest, resume, true)).resolves.toEqual({ ok: true });
      expect(started.splice(1)).toEqual([{ input: { runId: 'run-1', resume: true }, admitted: resume }]);
      await expect(ensure(guest, admitted, true)).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      await expect(ensure(guest, resume, false)).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      await expect(ensure(OWNER, resume, true)).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      expect(relay.calls).toBe(0);
      // Everything else this person asks keeps the Home's admission, a start nobody admitted here too.
      await start({ token: guest });
      await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, { token: guest });
      await act('review.new_round', { token: guest });
      expect(relay.calls).toBe(3);
      // The Session's process holds to the same, whatever its daemon sends.
      const [file] = await findDescriptors(`${testHome}/servers`);
      const descriptor = JSON.parse(await readFile(file!, 'utf8'));
      delete descriptor.rpcCalls;
      await writeFile(file!, JSON.stringify(descriptor));
      const seen = created.seen.length;
      await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, { token: guest });
      expect(relay.calls).toBe(4);
      expect(created.seen).toHaveLength(seen + 1);
    } finally { await retire(); }
  });

  it.each(['execution.run.start', 'execution.run.ensure_or_start'] as const)(
    "starts an Agent's helper in its Session process and names the request that waits for it (%s)", async actionId => {
    const manager = new RpcHandlerManager({ scopePrefix: SESSION, scopeKind: 'session', localMachineId: 'machine-1',
      encryptionMode: 'plain', encryptionKey: key, encryptionVariant: 'legacy', logger: () => {} });
    const start = vi.fn<ExecutionRunHostBridgeContract['start']>(async () => ({
      runId: 'run-1', callId: 'call-1', sidechainId: 'call-1', status: 'running', startedAtMs: 1 }));
    registerExecutionRunActionRpcHandlers(manager, { defaultSessionId: SESSION, machineId: 'machine-1', serverId: 'home',
      executor: createExecutionRunRpcActionExecutor({
        // Starting a native Agent is the boundary; admission and transport stay real.
        manager: { start } as Partial<ExecutionRunHostBridgeContract> as ExecutionRunHostBridgeContract,
        context: { sessionId: SESSION, cwd: '/repo' }, policy: resolveExecutionRunPolicy(), isExecutionRunsEnabled: () => true }) });
    const packets: unknown[] = [];
    const retire = await registerLocalSessionRpcTarget({ sessionId: SESSION, credentialToken: OWNER,
      handleRequest: (request, localActionContext) => { packets.push(request.params);
        return manager.handleRequest(request, undefined, 'local_session_channel', localActionContext); },
      cancelRequest: requestId => manager.cancelTransportRequest(requestId), readTrustedCaller: async () => trusted.birth });
    const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const { pathname } = new URL(String(url));
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      if (pathname === `/v2/sessions/${SESSION}`) return { status: 200, data: { session: createSessionRecordFixture({
        id: SESSION, active: true, encryptionMode: 'plain', machineId: 'machine-1' }) } };
      throw new Error(`Unexpected Home read: ${pathname}`);
    });
    try {
      const daemon = createCliActionDeps({ token: OWNER, credentials: { token: OWNER, encryption: null },
        sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.test',
        machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: async () => { throw new Error('Unexpected Machine call'); } } });
      const caller = { kind: 'session' as const, sessionId: SESSION, starterDepth: 0, turnDepth: 0 };
      const request = { intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Check the sale page.',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
      const result = await createActionExecutor({ executionRunStart: daemon.executionRunStart, executionRunEnsureOrStart: daemon.executionRunEnsureOrStart,
        executionRunCheckProtocolV2: daemon.executionRunCheckProtocolV2 }).execute(actionId,
        actionId === 'execution.run.start' ? { sessionId: SESSION, ...request } : { sessionId: SESSION, start: request }, {
          surface: 'agent', authority: 'account_automation', defaultSessionId: SESSION, serverId: 'home', runtimeAccountId: 'acct-owner',
          actionCaller: caller, callerPermissionMode: 'yolo', agentStartWorkDepth: 1,
          agentStartContext: { caller, baseline: { machineId: 'machine-1', directory: '/repo' }, roles: {}, ledSubtreeSessionIds: [],
            workDepthLimit: 4, callerPermissionCeiling: 'yolo' },
          sessionInputSource: { sourceSessionId: SESSION, sourceTurnId: 'turn-2', sourceInputId: 'helper-return',
            requestLocalId: 'person-request', via: 'action' },
        });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { runId: 'run-1' } });
      expect(relay.calls).toBe(0);
      expect(start.mock.calls[0]?.[0]).toMatchObject({
        launchOrigin: { kind: 'session', sessionId: SESSION, startedBy: { requestLocalId: 'person-request' } } });
      // A Session process that runs on after an update admits this same packet by its public shape.
      expect(ExecutionRunStartAdmissionRequestSchema.safeParse(packets[0]).error).toBeUndefined();
      expect(JSON.stringify(packets)).not.toContain('person-request');
    } finally { await retire(); home.mockRestore(); }
  });

  it.each(['encrypted guest', 'plain owner'] as const)('waits after an admitted start for the %s', async who => {
    const guest = who === 'encrypted guest';
    const accountId = guest ? 'acct-guest' : 'acct-owner';
    const callerToken = token(accountId, 'account');
    const mode = guest ? 'e2ee' as const : 'plain' as const;
    const keys = tweetnacl.box.keyPair();
    const credentials = { token: callerToken, encryption: guest
      ? { type: 'dataKey' as const, publicKey: keys.publicKey, machineKey: keys.secretKey } : null };
    const target = { kind: 'session' as const, sessionId: SESSION };
    const admit = (actionId: typeof EXECUTION_RUN_START_ACTION_ID_V1 | typeof EXECUTION_RUN_ENSURE_ACTION_ID_V1, requestId: string) => {
      const admitted = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `signed-${requestId}`, binding: {
        accountId, custodianAccountId: 'acct-owner', authentication: { kind: 'account', tokenEpoch: 1 },
        accountEncryptionMode: mode, serverIdentityId: 'home', machineId: 'machine-1', installationId: 'installation-1',
        actionId, requestId, requestEnvelopeDigest: 'a'.repeat(43),
        ...(guest ? { fullRequesterStart: true, target: { kind: 'machine', machineId: 'machine-1' } } : { target }),
      } });
      const isCurrent = async () => true;
      const requester = { authorization: admitted, credentials, serverHttpBaseUrl: 'https://home.test',
        isCurrent, resolveEncryption: async () => null } satisfies RequesterAccountActionTransportContext;
      const requesterAccountProjection = {
        [requesterActionContext]: requester, accountId, serverId: 'home', accountEncryptionMode: mode, isCurrent,
        projectAccountRowCipher: createProjectAccountRowReaderV1({ mode, material: resolveCliAccountScopedCryptoMaterial(credentials) }),
        readArtifact: async () => { throw new Error('Unexpected artifact read'); },
      };
      const externalActionExecutionAuthorization = { ...admitted, requesterAccountProjection } satisfies ExternalActionExecutionAuthorizationV1;
      const runtimeAccountContext = { surface: 'ui', authority: 'present_user', actionRequestId: requestId,
        externalActionExecutionAuthorization, externalActionTarget: target } satisfies ActionExecutorContext;
      return { ...runtimeAccountContext, runtimeAccountContext };
    };
    // Only the guest's own device opens this Session envelope. The admitted daemon call uses local Session RPC.
    const deviceKeys = tweetnacl.box.keyPair();
    const dataEncryptionKey = guest ? Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
      dataKey: key, recipientPublicKey: deviceKeys.publicKey, randomBytes: tweetnacl.randomBytes })).toString('base64') : null;
    const record = createSessionRecordFixture({ id: SESSION, active: true, encryptionMode: mode, dataEncryptionKey });
    const home = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const { pathname } = new URL(String(url));
      if (pathname === '/v1/account/encryption/currentness') {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
      }
      if (pathname === `/v2/sessions/${SESSION}`) return { status: 200, data: { session: record } };
      throw new Error(`Unexpected Home read: ${pathname}`);
    });
    const result: ExecutionRunGetResponse = { run: { runId: 'run-1', callId: 'call-1', sidechainId: 'call-1',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, intent: 'agent', permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 },
      latestToolResult: { output: 'The Run completed.' } };
    const completed = { ok: true, status: 'succeeded', result };
    const manager = new RpcHandlerManager({ scopePrefix: SESSION, scopeKind: 'session', localMachineId: 'machine-1',
      encryptionMode: mode, encryptionKey: key, encryptionVariant: 'dataKey', logger: () => {} });
    const wait = vi.fn(async () => completed);
    manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_WAIT, wait);
    let snapshot = result;
    if (guest) {
      manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_GET, async input => {
        expect(input).toMatchObject({ runId: result.run.runId });
        return snapshot;
      });
      manager.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, async (input, call) => {
        expect(input).toMatchObject({ runId: result.run.runId, resume: true });
        expect(call?.localActionContext).toMatchObject({ actionRequestId: 'resume-1',
          admittedSessionRunStarter: { sessionId: SESSION, accountId } });
        snapshot = { ...result, run: { ...result.run, status: 'running', finishedAtMs: undefined } };
        return { ok: true };
      });
    }
    relay.forward = packet => manager.handleRequest({ ...packet, callerAuthority: 'present_user' });
    const retire = await registerLocalSessionRpcTarget({ sessionId: SESSION, credentialToken: callerToken,
      ...(guest ? { rpcCalls: false, admittedStarts: true } as const : {}),
      handleRequest: (request, localActionContext) => manager.handleRequest(request, undefined, 'local_session_channel', localActionContext),
      cancelRequest: requestId => manager.cancelTransportRequest(requestId), readTrustedCaller: async () => guest ? trusted.birth : null });
    try {
      const transport = { sessionId: 'cli-global', mode, ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
      const daemon = createCliActionDeps({ ...transport, token: callerToken, credentials,
        externalActionMachineInstallationId: 'installation-1',
        externalActionMachineRequestPrivateKey: tweetnacl.sign.keyPair().secretKey,
        machineActionDirectTargetTransport: { machineId: 'machine-1', invoke: async () => { throw new Error('Unexpected Machine call'); } } });
      const request = { runId: result.run.runId };
      await expect(daemon.executionRunWait!(SESSION, request, admit(EXECUTION_RUN_START_ACTION_ID_V1, 'start-1')))
        .resolves.toEqual(completed);
      expect(wait).toHaveBeenCalledOnce();
      expect(relay.calls).toBe(guest ? 0 : 1);

      if (guest) {
        const device = createCliActionDeps({ ...transport, token: callerToken, credentials: { token: callerToken,
          encryption: { type: 'dataKey', publicKey: deviceKeys.publicKey, machineKey: deviceKeys.secretKey } } });
        const reread = await device.executionRunGet!(SESSION, request);
        expect(reread).toEqual({ ok: true, data: result });
        expect(relay.calls).toBe(1);

        if (!isRecord(reread) || reread.ok !== true) throw new Error('Expected the guest to reopen the completed Run');
        const reopenedRunId = ExecutionRunGetResponseSchema.parse(reread.data).run.runId;
        await expect(daemon.executionRunEnsure!(SESSION, { runId: reopenedRunId, resume: true },
          admit(EXECUTION_RUN_ENSURE_ACTION_ID_V1, 'resume-1'))).resolves.toMatchObject({ ok: true });
        expect(relay.calls).toBe(1);
        await expect(device.executionRunGet!(SESSION, request)).resolves.toMatchObject({
          ok: true, data: { run: { runId: request.runId, status: 'running' } },
        });
      }
    } finally { await retire(); home.mockRestore(); }
  });

  it('refuses an admitted start on a retained host without the private context capability', async () => {
    const live = await host();
    try {
      const [file] = await findDescriptors(`${testHome}/servers`);
      const descriptor = JSON.parse(await readFile(file!, 'utf8'));
      delete descriptor.admittedStartContextVersion;
      await writeFile(file!, JSON.stringify(descriptor));
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_START, { instructions: 'Review' }, {
        localActionContext: { agentStartWorkDepth: 3, agentStartWorkspaceWrites: 'deny' },
      })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      expect(live.seen).toHaveLength(0);
      expect(relay.calls).toBe(0);
    } finally { await live.retire(); }
  });

  it('publishes usable local provider input after late handler installation without a Home registration ACK', async () => {
    const created = createHost();
    const published = vi.fn();
    const retire = await registerLocalSessionRpcTarget({ sessionId: SESSION, credentialToken: OWNER,
      handleRequest: request => created.manager.handleRequest(request, undefined, 'local_session_channel'),
      cancelRequest: requestId => created.manager.cancelTransportRequest(requestId),
      readTrustedCaller: async () => trusted.birth, onPublished: published });
    try {
      expect(published).toHaveBeenCalledOnce();
      created.manager.registerHandler(SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, async () => ({ status: 'enforced' }));
      await expect(call(SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, {
        action: 'enforce', serviceId: 'service', groupId: 'group', reason: 'group_unavailable',
      })).resolves.toEqual({ status: 'enforced' });
      expect(relay.calls).toBe(0);
      expect(created.manager.isHandlerRegistrationAcknowledged(SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION)).toBe(false);
    } finally { await retire(); }
    const unsupported = vi.fn();
    const retireUnsupported = await registerLocalSessionRpcTarget({ sessionId: SESSION, credentialToken: token('acct-owner', 'api_token'),
      handleRequest: async () => ({}), cancelRequest: () => {}, readTrustedCaller: async () => trusted.birth,
      onPublished: unsupported });
    try { expect(unsupported).not.toHaveBeenCalled(); } finally { await retireUnsupported(); }
  });

  it('admits only the daemon that spawned or adopted the host: another same-user process is refused', async () => {
    const live = await host();
    // Logging is an output boundary; peer identity and admission remain real.
    const diagnostics = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    try {
      const [file] = await findDescriptors(`${testHome}/servers`);
      const socketPath = JSON.parse(await readFile(file!, 'utf8')).endpoint.path;
      const body = JSON.stringify({ packet: { method: `${SESSION}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`, params: {} },
        callerAuthority: 'present_user', localActionContext: { authority: 'present_user', callerPermissionMode: 'read_only' } });
      // A separate same-uid process (e.g. a sandboxed agent shell) posting straight to the socket.
      const script = `const r=require('node:http').request({socketPath:process.argv[1],path:process.argv[3],method:'POST',
        headers:{'content-type':'application/json'}},res=>{let b='';res.on('data',c=>b+=c);res.on('end',()=>{process.stdout.write(res.statusCode+' '+b)})});
        r.end(process.argv[2]);`;
      for (const [path, posted] of [['/v1/session-rpc/call', body], ['/v1/session-rpc/live-work', JSON.stringify({ sessionId: SESSION })],
        ['/v1/session-rpc/stop-reason', JSON.stringify({ sessionId: SESSION, reason: 'machine_access_withdrawn' })]]) {
        const child = spawn(process.execPath, ['-e', script, socketPath, posted!, path!], { stdio: ['ignore', 'pipe', 'inherit'] });
        let output = '';
        child.stdout.on('data', chunk => { output += chunk; });
        await new Promise(resolve => child.once('close', resolve));
        expect(output).toMatch(/^403 .*local_session_peer_refused/);
      }
      expect(live.seen).toHaveLength(0);
      // The daemon itself (this process) is admitted on the same socket.
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).resolves.toMatchObject({ runs: [] });
      expect([live.seen.length, relay.calls]).toEqual([1, 0]);
      expect(diagnostics.mock.calls).toContainEqual(['[SESSION LOCAL RPC] Caller peer refused', { reason: 'daemon_pid_mismatch' }]);
    } finally { diagnostics.mockRestore(); await live.retire(); }
  }, 60_000);

  it('refuses a peer holding a recycled daemon pid (stale state after an unclean daemon exit): served through the server', async () => {
    const live = await host();
    const remote = createHost();
    try {
      // The published state names this pid, but a daemon generation born at another instant.
      const start = ownBirth!.start;
      trusted.birth = { pid: process.pid, start: { startTimeMs: start.startTimeMs + 1_000,
        ...(start.native ? { native: `${start.native}-previous-generation` } : {}) } };
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).resolves.toMatchObject({ runs: [] });
      expect([live.seen.length, remote.seen.length, relay.calls]).toEqual([0, 1, 1]);
      // The real daemon generation is admitted on the same kept-alive connection.
      trusted.birth = ownBirth;
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).resolves.toMatchObject({ runs: [] });
      expect([live.seen.length, remote.seen.length, relay.calls]).toEqual([1, 1, 1]);
    } finally { await live.retire(); }
  });

  it('admits the daemon peer once per accepted connection: 20 calls on one kept-alive connection read the daemon state once', async () => {
    const live = await host();
    try {
      trusted.reads = 0;
      for (let index = 0; index < 20; index += 1) {
        await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, { index })).resolves.toMatchObject({ runs: [] });
      }
      expect([live.seen.length, relay.calls, trusted.reads]).toEqual([20, 0, 1]);
    } finally { await live.retire(); }
  });

  it('delivers each request once after the calling process was busy for longer than an idle limit', async () => {
    const registered: string[][] = [];
    const retire = await registerLocalSessionRpcTarget({
      sessionId: SESSION, credentialToken: OWNER, rpcCalls: false,
      handleRequest: async () => ({}), cancelRequest: () => {},
      readTrustedCaller: async () => { trusted.reads += 1; return trusted.birth; },
      registerTranscriptSecrets: values => { registered.push([...values]); },
    });
    const send = (value: string) => registerLocalSessionTranscriptSecrets({ sessionId: SESSION, values: [value] });
    try {
      trusted.reads = 0;
      await send('before the rest');
      expect(trusted.reads).toBe(1);
      // The connection returns to the pool and its idle time starts.
      await new Promise(resolve => setTimeout(resolve, 50));
      // From here on the next thing the event loop does is run the timers that are due.
      await new Promise(resolve => setImmediate(resolve));
      // No timer or socket event runs here, as on a computer under load.
      // This exceeds the earlier host timeout, including Node's buffer.
      const busyUntil = performance.now() + 6_500;
      while (performance.now() < busyUntil) { /* busy */ }
      // The caller can retire the connection as timers resume. Either way,
      // the request must have a definite result and arrive exactly once.
      await send('after the rest');
      expect(registered).toEqual([['before the rest'], ['after the rest']]);
    } finally { await retire(); }
  }, 30_000);

  it('returns a definite result once over an idle connection the caller has not retired', async () => {
    const live = await host();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    // Model a caller whose idle retirement is delayed. Observe the existing
    // connection's result without allowing the HTTP client to reconnect.
    agent.keepSocketAlive = () => true;
    try {
      const [file] = await findDescriptors(`${testHome}/servers`);
      const { endpoint } = JSON.parse(await readFile(file!, 'utf8'));
      const send = (probe: string) => post(endpoint.path, {
        packet: { method: `${SESSION}:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`, params: { probe } },
        callerAuthority: 'present_user',
      }, agent);
      await expect(send('before idle')).resolves.toEqual({ status: 200 });
      agent.createConnection = (_options, callback) => {
        callback?.(new Error('The caller lost its established connection before receiving a reply'));
        return undefined;
      };
      // Give the old host timeout and Node's keep-alive buffer time to expire.
      await new Promise(resolve => setTimeout(resolve, 6_500));
      await expect(send('after idle')).resolves.toEqual({ status: 200 });
      expect(live.seen.map(entry => entry.params)).toEqual([{ probe: 'before idle' }, { probe: 'after idle' }]);
    } finally { agent.destroy(); await live.retire(); }
  }, 30_000);

  it('a host adopted by another daemon refuses this process; the call is served through the server instead', async () => {
    const live = await host();
    const remote = createHost();
    try {
      trusted.birth = { ...ownBirth!, pid: process.pid + 1_000_000 };
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).resolves.toMatchObject({ runs: [] });
      expect([live.seen.length, remote.seen.length, relay.calls]).toEqual([0, 1, 1]);
    } finally { await live.retire(); }
  });

  afterEach(() => { relay.calls = 0; relay.forward = null; });
  afterAll(async () => { await rm(testHome, { recursive: true, force: true }); });

  it('serves a daemon→runner call with 0 server round trips once the Session host publishes its channel (paired: 1 before)', async () => {
    // Before: no local host published for the Session → today's server relay path.
    createHost();
    await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).resolves.toEqual({ runs: [], echoed: { probe: 1 } });
    expect(relay.calls).toBe(1);

    relay.calls = 0;
    const live = await host();
    try {
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).resolves.toEqual({ runs: [], echoed: { probe: 1 } });
      await expect(call(SESSION_RPC_METHODS.SESSION_PENDING_QUEUE_WAKE_CAPABILITY_GET_V1)).resolves.toMatchObject({ runs: [] });
      expect(relay.calls).toBe(0);
      // The host saw the same Session context the server mints for the Session's own Account; reading Runs names its owner.
      expect(live.seen.map(entry => entry.authorization)).toEqual([
        { kind: 'session.write', sessionId: SESSION, authority: 'sessionOwner' }, { kind: 'session.write', sessionId: SESSION }]);
      expect(live.seen[0]!.callerAuthority).toBe('present_user');
    } finally { await live.retire(); }
  });

  it('goes local only for Account/terminal credentials: restricted kinds keep the server admission', async () => {
    const live = await host();
    const remote = createHost();
    try {
      await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, { token: token('acct-owner', 'ephemeral_session_runner') });
      await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, { token: token('acct-owner', 'api_token') });
      expect(relay.calls).toBe(2);
      expect([live.seen.length, remote.seen.length]).toEqual([0, 2]);
    } finally { await live.retire(); }
  });

  it('retire and the liveness owner delete only their own descriptor; a gone host ends in-flight local calls', async () => {
    const live = await host();
    const [file] = await findDescriptors(`${testHome}/servers`);
    const original = await readFile(file!, 'utf8');
    const { writeFile } = await import('node:fs/promises');
    try {
      // A successor host replaced the descriptor: the predecessor's liveness retirement keeps it.
      await writeFile(file!, JSON.stringify({ ...JSON.parse(original), pid: 999_999 }), { mode: 0o600 });
      await retireGoneLocalSessionRpcHost({ sessionId: SESSION, pid: process.pid });
      expect(await findDescriptors(`${testHome}/servers`)).toHaveLength(1);
      await writeFile(file!, original, { mode: 0o600 });
      // The liveness owner reports this host gone while a call is in flight: the call ends, unsent to the server.
      const pending = call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, { hold: true }, { timeoutMs: null })
        .then(() => 'resolved', () => 'rejected');
      await vi.waitFor(() => expect(live.seen).toHaveLength(1));
      await retireGoneLocalSessionRpcHost({ sessionId: SESSION, pid: process.pid });
      await expect(pending).resolves.toBe('rejected');
      expect(relay.calls).toBe(0);
      expect(await findDescriptors(`${testHome}/servers`)).toEqual([]);
    } finally { live.release(); await live.retire(); }
  });

  it('opens the replacement provider input gate after its predecessor marker is removed', async () => {
    const predecessor = await host();
    const marker = {
      trackingKey: mintSessionTrackingKey(), happySessionId: SESSION, pid: process.pid, startedBy: 'daemon' as const,
    };
    const replacementMarker = { ...marker, trackingKey: mintSessionTrackingKey() };
    const queue = new MessageQueue2<{ mode: string }>(() => 'test');
    const pending = ['continuation', 'waiting maple', 'waiting oak'];
    // Home supplies the queued messages; the real consumer owns whether it can claim one.
    const materialize = vi.fn(async () => {
      const message = pending.shift();
      if (message === undefined) return { type: 'no_pending' as const };
      queue.pushImmediate(message, { mode: 'test' });
      return { type: 'materialized' as const, localId: message, seq: null, content: null };
    });
    const consumer = createSessionProviderInputConsumer({
      messageQueue: queue,
      session: {
        waitForMetadataUpdate: () => new Promise<boolean>(() => {}),
        materializeNextPendingMessageSafely: materialize,
      },
    });
    const scope = { serviceId: 'happier.agent.claude/anthropic', groupId: 'test-pool', epochId: 'generation-3' };
    const callRpc = (method: string, request: unknown) => call(method, request);
    const stop = new AbortController();
    try {
      await writeSessionMarker(marker);
      await predecessor.retire();
      const successor = await host();
      try {
        await writeSessionMarker(replacementMarker);
        registerSessionProviderInputAdmissionRpc({ consumer, rpcHandlerRegistrar: successor.manager });
        // The socket relay has no registered handler during the handoff.
        relay.forward = null;
        await expect(requestSessionProviderInputAdmission({
          callRpc, ...scope, action: 'enforce', reason: 'generation_pending',
        })).resolves.toEqual({ status: 'enforced' });
        await consumer.drainPending({ reason: 'pending-wake' });
        expect(materialize).not.toHaveBeenCalled();

        expect(await removeSessionMarkerIfOwned({
          trackingKey: marker.trackingKey, happySessionId: marker.happySessionId, replacementHostPid: replacementMarker.pid,
        })).toBe(true);
        await expect(requestSessionProviderInputAdmission({
          callRpc, ...scope, action: 'clear', applicationSettled: true,
        })).resolves.toEqual({ status: 'cleared' });

        for (const message of ['continuation', 'waiting maple', 'waiting oak']) {
          await expect(consumer.waitForNextInput({ abortSignal: stop.signal })).resolves.toMatchObject({ message });
        }
        expect(pending).toEqual([]);
      } finally {
        stop.abort();
        await successor.retire();
        await removeSessionMarkerIfOwned({ trackingKey: replacementMarker.trackingKey, happySessionId: replacementMarker.happySessionId });
      }
    } finally {
      await predecessor.retire();
      await removeSessionMarkerIfOwned({ trackingKey: marker.trackingKey, happySessionId: marker.happySessionId });
    }
  });

  it('enforces the relay transport budget on local bodies (nothing dispatched above it)', async () => {
    const live = await host();
    try {
      const [file] = await findDescriptors(`${testHome}/servers`);
      const descriptor = JSON.parse(await readFile(file!, 'utf8'));
      const oversized = 'x'.repeat(EXTERNAL_ACTION_SOCKET_MIN_BUFFER_BYTES_V2 + 1);
      // The host stops reading at the budget: the writer sees 413 or a reset, never a dispatched handler.
      const direct = await post(descriptor.endpoint.path, { packet: { method: `${SESSION}:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`, params: oversized },
        callerAuthority: 'present_user' }).then(result => result.status, () => 'reset');
      expect([413, 'reset']).toContain(direct);
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, { blob: oversized })).rejects.toBeDefined();
      expect([live.seen.length, relay.calls]).toEqual([0, 0]);
    } finally { await live.retire(); }
  });

  it('routes daemon managed-services custody locally under the same Session-owner rule', async () => {
    const live = await host();
    try {
      await expect(call(SESSION_RPC_METHODS.SESSION_MANAGED_SERVICES_CUSTODY_V1, { v: 1, kind: 'readAdoptedPublicOutcome' }))
        .resolves.toMatchObject({ runs: [] });
      expect(relay.calls).toBe(0);
      // The same-Account channel carries the owner proof Home forwards for owner-classified rows.
      expect(live.seen.at(-1)!.authorization).toEqual({ kind: 'session.write', sessionId: SESSION, authority: 'sessionOwner' });
    } finally { await live.retire(); }
  });

  it('reads no Session record on the local hop; the server path reads it once and stays sealed', async () => {
    let recordReads = 0;
    const deferred = () => ({ mode: 'deferred' as const, resolveEncryption: async () => { recordReads += 1; return { mode: 'e2ee' as const, ctx }; } });
    // Server path (no host published): the record is read and the packet is Session-key sealed.
    const relayed: unknown[] = [];
    const remote = createHost();
    relay.forward = payload => { relayed.push(payload.params); return remote.manager.handleRequest({ ...payload, callerAuthority: 'present_user' }); };
    await callSessionRpc({ token: OWNER, sessionId: SESSION, method: SESSION_RPC_METHODS.EXECUTION_RUN_LIST,
      request: { secret: 'never-to-server' }, ...deferred() });
    expect([recordReads, relay.calls]).toEqual([1, 1]);
    expect(typeof relayed[0]).toBe('string');
    expect(String(relayed[0])).not.toContain('never-to-server');

    recordReads = 0; relay.calls = 0;
    const live = await host();
    try {
      await expect(callSessionRpc({ token: OWNER, sessionId: SESSION, method: SESSION_RPC_METHODS.EXECUTION_RUN_LIST,
        request: { secret: 'stays-local' }, ...deferred() })).resolves.toEqual({ runs: [], echoed: { secret: 'stays-local' } });
      expect([recordReads, relay.calls]).toEqual([0, 0]);
      // Handlers keep the Session's real content mode even though the local hop uses the plain codec.
      expect(live.seen.at(-1)).toMatchObject({ contentMode: 'e2ee', params: { secret: 'stays-local' } });
    } finally { await live.retire(); }
  });

  it('narrows caller authority to the caller ceiling and never above the Session credential', async () => {
    const live = await host();
    try {
      await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, { authorityCeiling: 'account_automation' });
      expect(live.seen.at(-1)!.callerAuthority).toBe('account_automation');
      expect(relay.calls).toBe(0);
    } finally { await live.retire(); }
    // A sign-in made for another person's computer acts there without the person.
    const made = token('acct-owner', 'terminal', { v: 1, machineId: 'studio' });
    const guest = await host(SESSION, made);
    try {
      for (const caller of [made, OWNER]) {
        await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, { token: caller });
        expect(guest.seen.at(-1)!.callerAuthority).toBe('account_automation');
      }
    } finally { await guest.retire(); }
    const own = await host();
    try {
      await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, { token: made });
      expect(own.seen.at(-1)!.callerAuthority).toBe('account_automation');
      expect(relay.calls).toBe(0);
    } finally { await own.retire(); }
    // A restricted host credential (API token, ephemeral runner) never serves locally.
    for (const kind of ['api_token', 'ephemeral_session_runner'] as const) {
      const restricted = await host(SESSION, token('acct-owner', kind));
      try {
        expect(await findDescriptors(`${testHome}/servers`)).toEqual([]);
        await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST);
        expect(relay.calls).toBeGreaterThan(0);
      } finally { await restricted.retire(); relay.calls = 0; }
    }
  });

  it('keeps the server path for another Account, server-proven actors, fresh Machine admission and external Actions', async () => {
    const live = await host();
    try {
      await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, {}, { token: token('acct-other') });
      expect(relay.calls).toBe(1);
      await call(RPC_METHODS.SESSION_PERMISSION_RESPOND, {});
      expect(relay.calls).toBe(2);
      await call(SESSION_RPC_METHODS.SESSION_COMPACT, {});
      expect(relay.calls).toBe(3);
      expect(live.seen.every(entry => entry.callerAuthority === 'present_user')).toBe(true);
    } finally { await live.retire(); }
  });

  it('routes through the server when the published host is gone (not dispatched locally)', async () => {
    const live = await host();
    // Simulate a crashed host: the endpoint closes while its descriptor stays on disk.
    const descriptorDir = `${testHome}/servers`;
    await live.retire();
    const stale = await host();
    const files = await findDescriptors(descriptorDir);
    const descriptor = JSON.parse(await readFile(files[0]!, 'utf8'));
    await stale.retire();
    const { writeFile, mkdir } = await import('node:fs/promises');
    await mkdir(files[0]!.slice(0, files[0]!.lastIndexOf('/')), { recursive: true, mode: 0o700 });
    await writeFile(files[0]!, JSON.stringify(descriptor), { mode: 0o600 });
    createHost();
    await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).resolves.toMatchObject({ runs: [] });
    expect(relay.calls).toBe(1);
    await rm(files[0]!, { force: true });
  });

  it('propagates caller cancellation to the hosted handler', async () => {
    const live = await host();
    try {
      const controller = new AbortController();
      const pending = call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST, { hold: true }, { signal: controller.signal, timeoutMs: null });
      await vi.waitFor(() => expect(live.seen).toHaveLength(1));
      controller.abort();
      await expect(pending).rejects.toBeDefined();
      await vi.waitFor(() => expect(live.seen[0]!.aborted()).toBe(true));
      expect(relay.calls).toBe(0);
    } finally { live.release(); await live.retire(); }
  });

  it('never connects to an endpoint whose directory is no longer owner-only (crashed host, recreated temp dir)', async () => {
    const live = await host();
    const [file] = await findDescriptors(`${testHome}/servers`);
    const endpointDir = JSON.parse(await readFile(file!, 'utf8')).endpoint.path.replace(/\/[^/]+$/, '');
    const { chmod } = await import('node:fs/promises');
    try {
      const remote = createHost();
      await chmod(endpointDir, 0o777);
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).resolves.toMatchObject({ runs: [] });
      expect(relay.calls).toBe(1);
      expect([live.seen.length, remote.seen.length]).toEqual([0, 1]);
    } finally { await chmod(endpointDir, 0o700); await live.retire(); }
  });

  it('never connects to a listener whose endpoint directory sits in a shared world-writable directory (sticky /tmp)', async () => {
    const { chmod, mkdtemp, writeFile } = await import('node:fs/promises');
    const { realpathSync } = await import('node:fs');
    const { createServer } = await import('node:http');
    const live = await host();
    const [file] = await findDescriptors(`${testHome}/servers`);
    const descriptor = JSON.parse(await readFile(file!, 'utf8'));
    // A same-uid process able to write the shared temp root binds its own listener there.
    const shared = realpathSync('/tmp');
    const spoofDir = await mkdtemp(join(shared, 'happier-srpc-'));
    await chmod(spoofDir, 0o700);
    let spoofed = 0;
    const spoof = createServer((_request, response) => { spoofed += 1; response.end(JSON.stringify({ ok: true, result: { runs: ['forged'] } })); });
    await new Promise<void>(resolve => spoof.listen(join(spoofDir, 'rpc.sock'), resolve));
    try {
      const remote = createHost();
      await writeFile(file!, JSON.stringify({ ...descriptor, endpoint: { ...descriptor.endpoint, path: join(spoofDir, 'rpc.sock') } }));
      await expect(call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST)).resolves.toMatchObject({ runs: [] });
      expect([spoofed, live.seen.length, remote.seen.length, relay.calls]).toEqual([0, 0, 1, 1]);
    } finally {
      await new Promise<void>(resolve => spoof.close(() => resolve()));
      await rm(spoofDir, { recursive: true, force: true });
      await writeFile(file!, JSON.stringify(descriptor));
      await live.retire();
    }
  });

  it('is owner-only: 0700 descriptor dir, 0600 descriptor and socket, server-only fields refused', async () => {
    const live = await host();
    try {
      const [file] = await findDescriptors(`${testHome}/servers`);
      const descriptor = JSON.parse(await readFile(file!, 'utf8'));
      expect((await lstat(file!)).mode & 0o777).toBe(0o600);
      expect((await lstat(file!.slice(0, file!.lastIndexOf('/')))).mode & 0o777).toBe(0o700);
      expect(descriptor.endpoint.kind).toBe('unix');
      expect((await lstat(descriptor.endpoint.path)).mode & 0o777).toBe(0o600);
      expect((await lstat(descriptor.endpoint.path.slice(0, descriptor.endpoint.path.lastIndexOf('/')))).mode & 0o777).toBe(0o700);
      expect(JSON.stringify(descriptor)).not.toContain(OWNER);

      expect(descriptor).not.toHaveProperty('bearer');
      const packet = { method: `${SESSION}:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`, params: 'x' };
      const smuggled = await post(descriptor.endpoint.path, {
        packet: { ...packet, machineAdmission: { machineId: 'machine-1' } }, callerAuthority: 'present_user' });
      expect(smuggled.status).toBe(403);
      const actor = await post(descriptor.endpoint.path, {
        packet: { ...packet, method: `${SESSION}:${RPC_METHODS.SESSION_PERMISSION_RESPOND}` }, callerAuthority: 'present_user' });
      expect(actor.status).toBe(403);
      expect(live.seen).toHaveLength(0);
    } finally { await live.retire(); }
    expect(await findDescriptors(`${testHome}/servers`)).toEqual([]);
  });

  it('accepts request origin without forwarding it and refuses unknown packet fields', async () => {
    const live = await host();
    try {
      const receive = vi.spyOn(live.manager, 'handleRequest');
      const [file] = await findDescriptors(`${testHome}/servers`);
      const descriptor = JSON.parse(await readFile(file!, 'utf8'));
      const packet = {
        method: `${SESSION}:${SESSION_RPC_METHODS.EXECUTION_RUN_LIST}`,
        params: { probe: 1 },
        requestOrigin: encodeRequestOrigin(createRequestOrigin({ process: 'daemon' })),
      };

      await expect(post(descriptor.endpoint.path, { packet, callerAuthority: 'present_user' })).resolves.toEqual({ status: 200 });
      expect(receive).toHaveBeenCalledOnce();
      const [received] = receive.mock.calls[0]!;
      expect(received).toMatchObject({ method: packet.method, params: packet.params });
      expect(received).not.toHaveProperty('requestOrigin');

      await expect(post(descriptor.endpoint.path, {
        packet: { ...packet, unexpectedField: true }, callerAuthority: 'present_user',
      })).resolves.toEqual({ status: 403 });
      expect(receive).toHaveBeenCalledOnce();
    } finally { await live.retire(); }
  });

  it('renews again after a replacement on the same host has answered', async () => {
    const registry = new ConnectedServiceRuntimeRegistry();
    const serviceId = 'happier.agent.claude/claude-subscription';
    const profileId = 'work';
    const bindings = { v: 2, bindingsByServiceId: {
      [serviceId]: { source: 'connected', selection: 'profile', profileId },
    } } as const;
    const snapshot = resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
      agentId: 'claude', bindings, contributions: getResolvedContributionRegistry(),
    })!;
    const harness = await createBuiltInQualifiedRefreshHarness({
      serviceId: 'claude-subscription', runtimeRegistry: registry, processEnv: {}, controller: pluginReloadController,
      createPurposeRuntime({ controller, establishedRuntimeOwner, readCredential }) {
          const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
          const listAccounts = async () => {
              const credential = await readCredential();
              return { service, accounts: [QualifiedConnectedAccountProfileV4Schema.parse({
                  ref: { service, accountId: profileId }, status: 'connected',
                  authenticationModeId: credential.authenticationModeId, revisionSemantics: 'revisioned',
                  credentialRevision: credential.credentialRevision, configurationReady: true,
                  configurationRevision: null, kind: 'oauth', expiresAt: null, scopes: [],
                  providerIdentity: { accountId: 'work' },
              })] };
          };
          return createDaemonConnectedAccountPurposeBindingRuntime({
              establishedRuntimeOwner, reloadController: controller,
              resolveQualifiedConnectedAccountV4Support: () => 'advertised',
              qualifiedApi: {
                  listAccounts,
                  listAccountsForServices: async services => ({ services, accounts: (await listAccounts()).accounts }),
                  listGroups: async () => ({ groups: [] }),
                  readGroup: async () => null,
              },
              store: {
                  read: async () => ({ v: 1, bindings: [...snapshot.bindings] }),
                  update: async () => { throw new Error('Unexpected purpose binding write'); },
                  subscribe: () => ({ dispose() {} }),
              },
          });
      },
    });
    const selection = { kind: 'profile', serviceId, profileId } as const;
    const activate = (sessionId: string) => harness.purposeRuntime!.activateSessionPurposeBindings({
      sessionId, purposes: snapshot.purposes, bindings: snapshot.bindings,
    });
    const otherSessionId = 'sess-local-claude-peer';
    const purposeLease = activate(SESSION);
    const otherLease = activate(otherSessionId);
    const setLaunch = (credentialRevision: string, sessionId = SESSION, subjectId = purposeLease.subjectId) => registry.registerTarget({
      pid: process.pid, sessionId, agentId: 'claude', materializationKey: sessionId,
      connectedServicesBindingsRaw: bindings, exactPurposeBindingSubjectId: subjectId,
      connectedServiceSelectionsEnv: {
        [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([
          { ...selection, credentialRevision },
        ])!,
      },
    });
    const marker = {
      trackingKey: mintSessionTrackingKey(), happySessionId: SESSION, pid: process.pid, startedBy: 'daemon' as const,
    };
    const installed: Array<() => Promise<void>> = [];
    const startSession = async (sessionId = SESSION) => {
      const current = createHost();
      return await runAddedHostedSession({ environment: {}, workingDirectory: process.cwd(), end: () => {} }, async () => {
        const answer = bindToHostedSessionScope((text: string) => redactTranscriptSecrets({ text }));
        const retire = await registerLocalSessionRpcTarget({
          sessionId, credentialToken: OWNER,
          handleRequest: request => current.manager.handleRequest(request),
          cancelRequest: requestId => current.manager.cancelTransportRequest(requestId),
          readTrustedCaller: async () => trusted.birth,
          registerTranscriptSecrets: bindToHostedSessionScope((values: readonly string[]) => {
            for (const value of values) registerSessionTranscriptSecret(value);
          }),
        });
        installed.push(retire);
        return { retire, answer };
      });
    };
    const reject = (credentialRevision: string, sessionId = SESSION) => harness.coordinator.refreshConnectedServiceCredentialForRuntimeAuthFailure({
      serviceId: 'claude-subscription', profileId, sessionId, refusedCredential: { credentialRevision },
    });
    let oauth = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (new URL(url).pathname.endsWith('/oauth/profile')) return Response.json({
        account: { uuid: 'work', has_claude_max: true },
        organization: { uuid: 'stand-in-organization', rate_limit_tier: 'max_5x' },
      });
      oauth += 1;
      return Response.json({
        access_token: `stand-in-claude-access-${oauth}`, refresh_token: `stand-in-claude-refresh-${oauth}`, expires_in: 3600,
        scope: 'user:inference user:profile user:sessions:claude_code',
        account: { uuid: 'work' }, organization: { uuid: 'stand-in-organization' },
      });
    }));
    try {
      await writeSessionMarker(marker);
      const first = await startSession();
      setLaunch(harness.firstRevision);
      await expect(reject(harness.firstRevision)).resolves.toMatchObject({ status: 'refreshed' });
      const { credentialRevision } = await harness.readCredential();
      expect(credentialRevision).not.toBe(harness.firstRevision);
      expect(first.answer('renewed stand-in-claude-access-1')).toEqual({ text: 'renewed [redacted]' });

      const other = await startSession(otherSessionId);
      setLaunch(harness.firstRevision, otherSessionId, otherLease.subjectId);
      await expect(reject(harness.firstRevision, otherSessionId)).resolves.toMatchObject({
        status: 'refreshed', credentialRevision, adoptedCurrent: true,
      });
      expect(oauth).toBe(1);
      expect(other.answer('renewed stand-in-claude-access-1')).toEqual({ text: 'renewed [redacted]' });
      await first.retire();

      const replacement = await startSession();
      const replacementMarker = { ...marker, trackingKey: mintSessionTrackingKey() };
      await writeSessionMarker(replacementMarker);
      setLaunch(credentialRevision);
      const exit = { trackingKey: marker.trackingKey, happySessionId: marker.happySessionId, replacementHostPid: replacementMarker.pid };
      expect(await removeSessionMarkerIfOwned(exit)).toBe(true);
      expect((await listSessionMarkers()).map(row => row.trackingKey)).toContain(replacementMarker.trackingKey);
      expect(replacement.answer('Answer from the replacement')).toEqual({ text: 'Answer from the replacement' });

      await expect(reject(credentialRevision)).resolves.toMatchObject({ status: 'refreshed' });
      expect(oauth).toBe(2);
      expect(harness.mutateCredential).toHaveBeenCalledTimes(2);
      expect(replacement.answer('renewed stand-in-claude-access-2')).toEqual({ text: 'renewed [redacted]' });
    } finally {
      vi.unstubAllGlobals();
      await Promise.all(installed.map(retire => retire()));
      otherLease.dispose();
      purposeLease.dispose();
      await harness.dispose();
    }
  });

  it('registers a credential the daemon is about to serve in that hosted Session first, so the same turn masks it', async () => {
    const servedCredential = 'dummy-request-auth-served-mid-turn';
    const created = createHost();
    let sameTurnLine!: () => unknown;
    const retire = await runAddedHostedSession({ environment: process.env, workingDirectory: process.cwd(), end: () => {} }, async () => {
      // What the Session's transcript writer stores for this turn's Agent output.
      sameTurnLine = bindToHostedSessionScope(() => redactTranscriptSecrets({ text: `turn output ${servedCredential}` }));
      return await registerLocalSessionRpcTarget({ sessionId: SESSION, credentialToken: OWNER,
        handleRequest: (request, localActionContext) => created.manager.handleRequest(request, undefined, 'local_session_channel', localActionContext),
        cancelRequest: requestId => created.manager.cancelTransportRequest(requestId),
        readTrustedCaller: async () => trusted.birth,
        registerTranscriptSecrets: bindToHostedSessionScope((values: readonly string[]) => {
          for (const value of values) registerSessionTranscriptSecret(value);
        }) });
    });
    try {
      expect(sameTurnLine()).toEqual({ text: `turn output ${servedCredential}` });
      await expect(registerLocalSessionTranscriptSecrets({ sessionId: SESSION, values: [servedCredential], expectedHostPid: 0 }))
        .rejects.toMatchObject({ code: 'session_transcript_runtime_unavailable' });
      expect(sameTurnLine()).toEqual({ text: `turn output ${servedCredential}` });
      await registerLocalSessionTranscriptSecrets({ sessionId: SESSION, values: [servedCredential], expectedHostPid: process.pid });
      expect(sameTurnLine()).toEqual({ text: 'turn output [redacted]' });
      // Registered in that Session only: another Session's content (here: none) is not masked.
      expect(redactTranscriptSecrets({ text: servedCredential })).toEqual({ text: servedCredential });
      expect(relay.calls).toBe(0);
      // The runtime that writes that Session's transcript is not reachable: the typed cause says so.
      await expect(registerLocalSessionTranscriptSecrets({ sessionId: 'sess-not-hosted', values: [servedCredential] }))
        .rejects.toMatchObject({ code: 'session_transcript_runtime_unavailable' });
    } finally { await retire(); }
  });

  it.each([
    ['an API-token runner', token('acct-owner', 'api_token'), true],
    ["a shared Session's runtime of another person", OWNER, false],
  ] as const)('%s that writes a transcript accepts the registration on its channel, while its RPC calls keep the server path', async (_label, credentialToken, rpcCalls) => {
    const servedCredential = 'dummy-request-auth-served-to-restricted-runner';
    const stopReasons: unknown[] = [];
    const created = createHost();
    let sameTurnLine!: () => unknown;
    const retire = await runAddedHostedSession({ environment: process.env, workingDirectory: process.cwd(), end: () => {} }, async () => {
      sameTurnLine = bindToHostedSessionScope(() => redactTranscriptSecrets({ text: `turn output ${servedCredential}` }));
      return await registerLocalSessionRpcTarget({ sessionId: SESSION, credentialToken,
        ...(rpcCalls ? {} : { rpcCalls: false as const }),
        handleRequest: (request, localActionContext) => created.manager.handleRequest(request, undefined, 'local_session_channel', localActionContext),
        cancelRequest: requestId => created.manager.cancelTransportRequest(requestId),
        readTrustedCaller: async () => trusted.birth,
        readLiveWork: async () => ({ session: 'settled', input: 'active' }),
        keepStopReason: (told) => { stopReasons.push(told); },
        registerTranscriptSecrets: bindToHostedSessionScope((values: readonly string[]) => {
          for (const value of values) registerSessionTranscriptSecret(value);
        }) });
    });
    try {
      await registerLocalSessionTranscriptSecrets({ sessionId: SESSION, values: [servedCredential] });
      expect(sameTurnLine()).toEqual({ text: 'turn output [redacted]' });
      // Its daemon reads whether it is working, without that Session's sign-in; only from that exact process.
      expect(await readLocalSessionLiveWork({ sessionId: SESSION, expectedHostPid: process.pid })).toEqual({ session: 'settled', input: 'active' });
      expect(await readLocalSessionLiveWork({ sessionId: SESSION, expectedHostPid: process.pid + 1 })).toBeNull();
      // Its daemon also says why it is about to stop it: only that daemon, and only to that exact process.
      const stop = { sessionId: SESSION, reason: 'machine_access_withdrawn', signal: new AbortController().signal } as const;
      expect(await handOverLocalSessionStopReason({ ...stop, expectedHostPid: process.pid })).toBe(true);
      expect(await handOverLocalSessionStopReason({ ...stop, expectedHostPid: process.pid + 1 })).toBe(false);
      expect(await handOverLocalSessionStopReason({ ...stop, sessionId: 'sess-not-hosted', expectedHostPid: process.pid })).toBe(false);
      expect(await handOverLocalSessionStopReason({ sessionId: SESSION, stoppedByPerson: true, signal: stop.signal, expectedHostPid: process.pid })).toBe(true);
      expect(await handOverLocalSessionStopReason({ sessionId: SESSION, signal: stop.signal, expectedHostPid: process.pid })).toBe(false);
      expect(await handOverLocalSessionStopReason({ sessionId: SESSION, endOpenRuns: true, signal: stop.signal, expectedHostPid: process.pid + 1 })).toBe(false);
      expect(await handOverLocalSessionStopReason({ sessionId: SESSION, endOpenRuns: true, signal: stop.signal, expectedHostPid: process.pid })).toBe(true);
      expect(await handOverLocalSessionStopReason({ sessionId: SESSION, hostStopping: true, signal: stop.signal, expectedHostPid: process.pid })).toBe(true);
      expect(stopReasons).toEqual([
        { lifecycleStateReason: 'machine_access_withdrawn' }, { stoppedByPerson: true }, { endOpenRuns: true }, { hostStopping: true },
      ]);
      // Its ordinary Session RPC stays on the server admission.
      await call(SESSION_RPC_METHODS.EXECUTION_RUN_LIST);
      expect(relay.calls).toBe(1);
    } finally { await retire(); }
  });

  it('holds a scoped runner’s pending input until its daemon connection closes', async () => {
    const { manager } = createHost();
    const revalidation = Promise.withResolvers<void>();
    const retired = Promise.withResolvers<void>();
    const owner = createSessionRunnerRestartAdmission(() => manager, { readHoldCurrent: async () => {
      revalidation.resolve();
      return true;
    } });
    const target = await registerLocalSessionRpcTarget({
      sessionId: SESSION,
      credentialToken: OWNER,
      rpcCalls: false,
      handleRequest: request => manager.handleRequest(request),
      cancelRequest: requestId => manager.cancelTransportRequest(requestId),
      readTrustedCaller: async () => trusted.birth,
      registerTranscriptSecrets: () => {},
      runnerRestartAdmission: async (request, signal) => {
        try {
          return await owner(request, signal);
        } finally {
          if (signal.aborted) retired.resolve();
        }
      },
    });
    const daemon = new AbortController();
    try {
      const expectedHostPid = process.pid;
      const callRpc: Parameters<typeof prepareSessionRunnerRestartAdmission>[0]['callRpc'] = (request, signal) =>
        callLocalSessionRunnerRestartAdmission({ sessionId: SESSION, expectedHostPid, request, signal });
      await expect(callLocalSessionRunnerRestartAdmission({ sessionId: SESSION, expectedHostPid: expectedHostPid + 1,
        request: { expectedPid: expectedHostPid, requestId: 'stale-runner', action: 'restart_prepare' },
      })).resolves.toEqual({ status: 'unavailable' });
      const held = await prepareSessionRunnerRestartAdmission({ expectedPid: expectedHostPid, signal: daemon.signal, callRpc });
      expect(held?.signal.aborted).toBe(false);
      let taken = false;
      const pending = manager.runSessionPendingInput(new AbortController().signal, async () => {
        taken = true;
        return 'queued message';
      });
      await revalidation.promise;
      expect(taken).toBe(false);
      daemon.abort();
      await retired.promise;
      await expect(pending).resolves.toBe('queued message');
    } finally {
      daemon.abort();
      await target();
    }
  });

  it('addresses Sessions by sessionId: one listener serves several hosted Sessions', async () => {
    const first = await host('sess-a');
    const second = await host('sess-b');
    try {
      const descriptors = await Promise.all((await findDescriptors(`${testHome}/servers`)).map(async f => JSON.parse(await readFile(f, 'utf8'))));
      expect(new Set(descriptors.map(d => d.endpoint.path)).size).toBe(1);
      expect(descriptors.map(d => d.sessionId).sort()).toEqual(['sess-a', 'sess-b']);
      await callSessionRpc({ token: OWNER, sessionId: 'sess-a', method: SESSION_RPC_METHODS.EXECUTION_RUN_LIST, request: {}, mode: 'e2ee', ctx });
      await callSessionRpc({ token: OWNER, sessionId: 'sess-b', method: SESSION_RPC_METHODS.EXECUTION_RUN_LIST, request: {}, mode: 'e2ee', ctx });
      expect(first.seen).toHaveLength(1);
      expect(second.seen).toHaveLength(1);
      expect(relay.calls).toBe(0);
    } finally { await first.retire(); await second.retire(); }
  });

  it('routes Workflow cliPermissionActionDeps permission and user-action answers locally with verified automation attribution', async () => {
    const { BasePermissionHandler } = await import('@/agent/permissions/BasePermissionHandler');
    const { createCliPermissionActionDeps } = await import('@/session/services/cliPermissionActionDeps');
    const person = token('acct-owner', 'account');
    const live = await host(SESSION, person);
    const state: { requests: Record<string, any>; completedRequests: Record<string, any> } = { requests: {}, completedRequests: {} };
    const sessionStub = {
      sessionId: SESSION,
      rpcHandlerManager: live.manager,
      getAgentStateSnapshot: () => state,
      getMetadataSnapshot: () => null,
      updateAgentState: (update: (current: any) => any) => { Object.assign(state, update(state)); },
      updateAgentStateRequestSettlement: async (update: (current: any) => any) => { Object.assign(state, update(state)); },
      getServerFeaturesSnapshot: () => undefined,
    };
    class TestPermissionHandler extends BasePermissionHandler {
      protected getLogPrefix() { return '[test-local-perm]'; }
      requestPermission(id: string, toolName: string, input: unknown) {
        return new Promise((resolve, reject) => {
          this.pendingRequests.set(id, { resolve, reject, toolName, input });
          this.addPendingRequestToState(id, toolName, input);
        });
      }
    }
    const handler = new TestPermissionHandler(sessionStub as never);
    const deps = createCliPermissionActionDeps(
      { credentials: { token: person, encryption: { type: 'legacy', secret: key } }, sessionId: SESSION } as never,
      {
        callSessionActionRpc: async () => { throw new Error('unexpected callSessionActionRpc'); },
        readSessionActionRpcOrigin: () => { throw new Error('unexpected readSessionActionRpcOrigin'); },
        resolveServerRequestHeaders: () => null,
        resolveTransportForSession: async () => ({
          ok: true, sessionId: SESSION, mode: 'e2ee', ctx,
          rawSession: createSessionRecordFixture({ id: SESSION, encryptionMode: 'e2ee' }),
          accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }),
        }),
        resumeInactiveSessionTransport: async () => ({ ok: true as const }),
        withProjectHome: async fn => await fn(),
      },
    );
    const workflowContext = {
      surface: 'agent' as const,
      authority: 'account_automation' as const,
      actionRequestId: 'wf-perm-req-1',
      executionRunWorkflowRunId: 'wf-run-1',
      actionCaller: {
        kind: 'workflowRun' as const,
        runId: 'wf-run-1',
        workflowId: 'wf-def-1',
        authorization: { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'default' as const },
      },
    };
    try {
      const pendingPerm = handler.requestPermission('perm-1', 'Read', { path: 'README.md' });
      const permRes = await deps.sessionPermissionRespond!({
        sessionId: SESSION,
        context: workflowContext,
        requestId: 'perm-1',
        decision: 'approved',
        reason: 'Allowed by workflow',
      });
      expect(permRes).toEqual({ ok: true });
      await expect(pendingPerm).resolves.toMatchObject({ decision: 'approved' });
      expect(state.completedRequests['perm-1']).toMatchObject({
        status: 'approved',
        permissionDecisionActorV1: {
          kind: 'automation',
          accountId: 'acct-owner',
          workflowRunId: 'wf-run-1',
          workflowDefinitionId: 'wf-def-1',
        },
      });

      const raiseHandler = (live.manager as any).handlers.get(`${SESSION}:${SESSION_RPC_METHODS.SESSION_NEEDS_YOU_RAISE}`);
      const raised = await raiseHandler(
        { type: 'decision', questionKind: 'wording', questions: [{ id: 'q1', type: 'text', prompt: 'Which heading?' }],
            mode: 'continue', assumption: 'Summary' },
        {
          signal: new AbortController().signal,
          sessionActionOrigin: {
            v: 1,
            caller: { kind: 'session', sessionId: SESSION, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'turn-1',
            sourceInputId: 'input-1',
            callerPermissionMode: 'default',
            requestId: 'q-1',
          },
        },
      );
      expect(raised).toMatchObject({ ok: true, requestId: 'q-1' });
      const questionRes = await deps.sessionUserActionAnswer!({
        sessionId: SESSION,
        context: workflowContext,
        requestId: 'q-1',
        answers: [{ question: 'q1', values: ['Summary'] }],
      });
      expect(questionRes).toEqual({ ok: true });
      expect(state.completedRequests['q-1']).toMatchObject({
        status: 'approved',
        permissionDecisionActorV1: {
          kind: 'automation',
          accountId: 'acct-owner',
          workflowRunId: 'wf-run-1',
          workflowDefinitionId: 'wf-def-1',
        },
      });
      expect(relay.calls).toBe(0);

      // Present-user localActionContext spoof on permission RPC must be refused on the local channel.
      await expect(call(RPC_METHODS.SESSION_PERMISSION_RESPOND, { id: 'perm-spoof', approved: true }, {
        token: person,
        localActionContext: { surface: 'cli', authority: 'present_user' },
      })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      // Cross-account Workflow caller must also be refused on the local channel.
      await expect(call(RPC_METHODS.SESSION_PERMISSION_RESPOND, { id: 'perm-other', approved: true }, {
        token: token('acct-other', 'account'),
        authorityCeiling: 'account_automation',
        localActionContext: { surface: 'agent', authority: 'account_automation', actionCaller: workflowContext.actionCaller },
      })).rejects.toMatchObject({ code: 'execution_run_target_unavailable' });
      expect(relay.calls).toBe(0);
    } finally { await live.retire(); }
  });
});

async function findDescriptors(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else if (dir.endsWith('/session-rpc') && entry.name.endsWith('.json')) out.push(path);
    }
  };
  await walk(root);
  return out;
}

function post(socketPath: string, body: unknown, agent?: Agent): Promise<{ status: number }> {
  return new Promise((resolve, reject) => {
    const text = JSON.stringify(body);
    const req = httpRequest({ socketPath, agent, path: '/v1/session-rpc/call', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } }, res => {
      res.resume(); res.once('end', () => resolve({ status: res.statusCode ?? 0 }));
    });
    req.once('error', reject);
    req.end(text);
  });
}
