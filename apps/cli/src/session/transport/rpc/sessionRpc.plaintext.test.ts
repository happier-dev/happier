import { verifyExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readRpcErrorCode, RpcError } from '@happier-dev/protocol/rpcErrors';
import { projectSocketRpcTargetAcknowledgementV1 } from '@happier-dev/protocol/socketRpc';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { AgentState } from '@/api/types';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { decrypt, decodeBase64, encrypt, encodeBase64 } from '@/api/encryption';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { API_TOKEN_FULL_GRANT_V1, type ActionExecutorContext } from '@happier-dev/protocol';
import { createSocketIoManagerStub } from '@/testkit/backends/apiSessionSocketHarness';
import { io } from 'socket.io-client';
import axios from 'axios';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { admitRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import * as persistence from '@/persistence';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { logger as fileLogger } from '@/ui/logger';
import { createCapabilitiesService } from '@/capabilities/service';
import { executionRunsCapability } from '@/capabilities/registry/toolExecutionRuns';
import { CHECKLIST_IDS } from '@/capabilities/checklistIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';

const automationNotices = [{ code: 'action_automations_not_checked', reason: 'matching_unavailable' }];

let nextRpcAck: any = null;
let nextSocket: FakeSocket | null = null;
let configureNextSocket: ((socket: FakeSocket) => void) | null = null;

class FakeSocket {
  public io = createSocketIoManagerStub();
  public connected = false;
  private handlers = new Map<string, Array<(...args: any[]) => void>>();
  public emitted: Array<{ event: string; data: any }> = [];
  public onEmit: (() => void) | null = null;
  public connectError: Error | null = null;
  public disconnectAfterConnect = false;
  public rejectAcksOnDisconnect = true;
  public emitError: Error | null = null;
  public ackMode: 'sync' | 'never' = 'sync';
  public delayedAck: ((payload: unknown) => void) | null = null;
  public disconnectCalls = 0;
  public closeCalls = 0;
  private pendingAcks = new Set<(error: Error) => void>();

  on(event: string, handler: (...args: any[]) => void) {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
    return this;
  }

  off(event: string, handler: (...args: any[]) => void) {
    const list = this.handlers.get(event) ?? [];
    this.handlers.set(event, list.filter((item) => item !== handler));
    return this;
  }

  removeListener(event: string, handler: (...args: any[]) => void) {
    return this.off(event, handler);
  }

  listenerCount(event: string) {
    return this.handlers.get(event)?.length ?? 0;
  }

  trigger(event: string, ...args: any[]) {
    if (event === 'disconnect') {
      this.connected = false;
      if (this.rejectAcksOnDisconnect) {
        for (const reject of this.pendingAcks) reject(new Error('RPC socket disconnected before acknowledgement'));
      }
      this.pendingAcks.clear();
    }
    for (const handler of this.handlers.get(event) ?? []) handler(...args);
  }

  connect() {
    if (this.connectError) {
      for (const handler of this.handlers.get('connect_error') ?? []) {
        handler(this.connectError);
      }
      return this;
    }
    this.connected = true;
    for (const handler of this.handlers.get('connect') ?? []) {
      handler();
    }
    if (this.disconnectAfterConnect) {
      this.connected = false;
      this.trigger('disconnect', 'transport close');
    }
    return this;
  }

  emit(event: string, data: any, callback?: (payload: any) => void) {
    if (this.emitError) {
      throw this.emitError;
    }
    this.emitted.push({ event, data });
    this.onEmit?.();
    if (this.ackMode === 'never') {
      this.delayedAck = callback ?? null;
      return this;
    }
    if (typeof nextRpcAck === 'function') {
      void Promise.resolve(nextRpcAck(data)).then(callback);
    } else callback?.(nextRpcAck ?? { ok: true, result: { echoed: data.params } });
    return this;
  }

  // Socket.IO's promise acknowledgement rejects its pending callback on disconnect.
  emitWithAck(event: string, data: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
      this.pendingAcks.add(reject);
      try {
        this.emit(event, data, (value) => {
          this.pendingAcks.delete(reject);
          resolve(value);
        });
      } catch (error) {
        this.pendingAcks.delete(reject);
        reject(error);
      }
    });
  }

  disconnect() {
    this.connected = false;
    this.disconnectCalls += 1;
  }

  close() {
    this.closeCalls += 1;
  }

  removeAllListeners() {
    this.handlers.clear();
  }
}

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => {
    nextSocket = new FakeSocket();
    configureNextSocket?.(nextSocket);
    return nextSocket;
  }),
}));

function holdNextRpcAcknowledgement() {
  const dispatched = Promise.withResolvers<FakeSocket>();
  configureNextSocket = socket => {
    socket.ackMode = 'never';
    socket.onEmit = () => dispatched.resolve(socket);
  };
  return async (settlement: Promise<unknown>) => {
    const socket = await Promise.race([dispatched.promise, settlement.then(outcome => {
      throw new Error(`Call settled before its RPC was emitted: ${JSON.stringify(outcome)}`);
    })]);
    const acknowledge = socket.delayedAck;
    if (!acknowledge) throw new Error('RPC dispatch did not install its acknowledgement callback');
    return { socket, acknowledge };
  };
}

import { callSessionRpc, readSessionRpcRequestDisposition } from './sessionRpc';
import { startExecutionRunStream, waitForExecutionRun, watchExecutionRun } from '@/session/services/executionRuns';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

describe('execution-run caller authority at the Socket.IO boundary', () => {
  it('separates connection from a pending RPC acknowledgement in opt-in phase observations', async () => {
    vi.stubEnv('HAPPIER_WEB_LATENCY_TRACE', '1');
    const sink = vi.spyOn(fileLogger, 'debugLocalFile').mockImplementation(() => undefined);
    configureNextSocket = socket => { socket.ackMode = 'never'; };
    const pending = callSessionRpc({ token: 'token', sessionId: 'session', mode: 'plain',
      method: 'session.update.post', request: { summary: 'private payload' } });
    try {
      await vi.waitFor(() => expect(nextSocket?.delayedAck).toBeTypeOf('function'));
      expect(sink).toHaveBeenCalledWith('[web-latency]', expect.objectContaining({
        phase: 'session.rpc.connect', status: 'completed',
      }));
      expect(sink).toHaveBeenCalledWith('[web-latency]', expect.objectContaining({
        phase: 'session.rpc.ack', status: 'started', sessionId: 'session',
        requestId: nextSocket?.emitted.find(entry => entry.event === 'rpc-call')?.data.requestId,
      }));
      expect(sink).toHaveBeenCalledWith('[web-latency]', expect.objectContaining({
        phase: 'session.rpc.issued', status: 'started', sessionId: 'session',
      }));
      expect(sink.mock.calls.some(([, value]) => typeof value === 'object' && value !== null
        && 'phase' in value && value.phase === 'session.rpc.ack' && 'status' in value && value.status === 'completed')).toBe(false);
      nextSocket?.delayedAck?.({ ok: true, result: { persisted: true } });
      expect(await pending).toEqual({ persisted: true });
      expect(sink).toHaveBeenCalledWith('[web-latency]', expect.objectContaining({
        phase: 'session.rpc.ack', status: 'completed',
      }));
      expect(JSON.stringify(sink.mock.calls)).not.toContain('private payload');
    } finally {
      nextSocket?.delayedAck?.({ ok: true, result: null });
      await pending;
      configureNextSocket = null;
      sink.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    nextRpcAck = null;
    nextSocket = null;
  });

  it('keeps an automation stream call narrowed when using Account credentials', async () => {
    nextRpcAck = { ok: true, result: { streamId: 'voice-stream' } };
    const request = {
      token: 'account-token', sessionId: 'voice-session', mode: 'plain' as const, ctx: null,
      authorityCeiling: 'account_automation' as const, localActionContext: undefined,
      request: { runId: 'voice-run', message: 'Agent-authored turn' },
    };
    await expect(startExecutionRunStream(request)).resolves.toMatchObject({ ok: true, data: { streamId: 'voice-stream' } });
    expect(vi.mocked(io).mock.calls.at(-1)?.[1]?.auth).toMatchObject({
      token: 'account-token', authorityCeiling: 'account_automation', clientPurpose: 'scoped-rpc',
    });
  });

  it.each([
    { scope: 'attached', authority: 'account_automation', surface: 'agent', caller: 'session', expectedAuthority: 'account_automation' },
    { scope: 'detached', authority: 'account_automation', surface: 'agent', caller: 'session', expectedAuthority: 'account_automation' },
    { scope: 'attached', authority: 'present_user', surface: 'cli', caller: 'host', expectedAuthority: 'present_user' },
    { scope: 'attached', authority: 'present_user', surface: 'cli', caller: 'session', expectedAuthority: 'account_automation' },
  ] as const)('carries $expectedAuthority for the $caller caller stamped $authority through $scope list RPC', async ({
    scope, authority, surface, caller, expectedAuthority,
  }) => {
    const sessionId = 'c000000000000000000000000';
    // Only Home HTTP and Socket.IO are replaced; Session resolution, Action
    // options, CLI adapters, codecs and socket admission execute normally.
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200,
        data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200,
        data: { mode: 'plain', updatedAt: 1 } };
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
        createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
          machineId: 'voice-machine', metadata: JSON.stringify({ machineId: 'voice-machine' }) }),
      } };
      if (String(url).endsWith('/v1/machines/voice-machine')) return { status: 200, data: { machine: {
        id: 'voice-machine', kind: 'persistent', storageMode: 'plain',
        revokedAt: null, replacedByMachineId: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      } } };
      throw new Error(`Unexpected Home HTTP boundary: ${url}`);
    });
    nextRpcAck = (request: { method: string }) => ({ ok: true, result: request.method.endsWith(RPC_METHODS.CAPABILITIES_DESCRIBE)
      ? createCapabilitiesService({ capabilities: [executionRunsCapability],
        checklists: { [CHECKLIST_IDS.NEW_SESSION]: [], [CHECKLIST_IDS.MACHINE_DETAILS]: [] },
        buildContext: async () => { throw new Error('Protocol description does not probe the Machine'); },
      }).describe()
      : { runs: [] } });
    const credentials = { token: 'account-token', encryption: null };
    const executor = createActionExecutor(createCliActionDeps({
      token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null,
    }));
    const result = await executor.execute('execution.run.list', { sessionId: scope === 'attached' ? sessionId : null }, {
      surface, authority, defaultSessionId: sessionId,
      actionCaller: caller === 'session'
        ? { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }
        : { kind: 'host' },
      executionRunTargetMachineId: 'voice-machine',
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { runs: [] } });
    const socketAuth = vi.mocked(io).mock.calls.map((call) => call[1]?.auth);
    expect(socketAuth.length).toBeGreaterThan(0);
    expect(socketAuth.every((auth) => auth !== null && typeof auth === 'object'
      && (expectedAuthority === 'account_automation'
        ? 'authorityCeiling' in auth && auth.authorityCeiling === 'account_automation'
        : !('authorityCeiling' in auth)))).toBe(true);
  });
});

describe('Goal RPC acknowledgement lifetime through the CLI owner', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    nextRpcAck = null;
    nextSocket = null;
    configureNextSocket = null;
  });

  it('retires the retained Windows Agent Goal RPC wait on caller cancellation', async () => {
    const sessionId = 'c123456789012345678901234';
    const credentials = { token: 'goal-token', encryption: null };
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true,
      machineId: 'goal-machine', metadata: JSON.stringify({ machineId: 'goal-machine', path: '/repo' }) });
    await updateMachineRegistration(() => ({ machineId: 'goal-machine' }));
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      }
      if (String(url).endsWith('/v2/account/settings')) {
        return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      }
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
      throw new Error(`Unexpected Home HTTP boundary: ${url}`);
    });
    configureNextSocket = socket => { socket.ackMode = 'never'; };
    const { callBuiltInHappierTool } = await import('@/agent/tools/happierTools/callBuiltInHappierTool');
    const cancellation = new AbortController();
    const interruptListeners = process.listenerCount('SIGINT');
    let settled = false;
    // POSIX Agents use Session MCP. Exercise the retained Windows bridge by
    // substituting only the OS platform at its synchronous transport selection.
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    let call: ReturnType<typeof callBuiltInHappierTool>;
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
      call = callBuiltInHappierTool({ credentials, sessionId, toolName: 'session_goal_get', args: {},
        surface: 'agent', signal: cancellation.signal });
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    const pending = call.then(
        result => { settled = true; return result; }, error => { settled = true; return error; });
    try {
      await vi.waitFor(() => expect(nextSocket?.delayedAck).toBeTypeOf('function'));
      const socket = nextSocket;
      const requestId = socket?.emitted.find(packet => packet.event === 'rpc-call')?.data.requestId;
      cancellation.abort();
      await vi.waitFor(() => expect(settled, 'Tool cancellation must release its RPC wait').toBe(true));
      expect(socket?.emitted).toContainEqual({ event: 'rpc-cancel', data: { requestId } });
      await pending;
      expect(process.listenerCount('SIGINT')).toBe(interruptListeners);
    } finally {
      cancellation.abort();
      nextSocket?.delayedAck?.({ ok: true, result: {} });
      await pending;
    }
  });

  it('retires the one-shot CLI Goal tool Home Action wait on caller cancellation', async () => {
    const sessionId = 'c123456789012345678901234';
    const credentials = { token: `hap_v1_11111111-1111-4111-8111-111111111111_${'A'.repeat(43)}`,
      encryption: null, credentialProvenance: 'api_token' as const };
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true,
      machineId: 'goal-machine', metadata: JSON.stringify({ machineId: 'goal-machine', path: '/repo' }) });
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      }
      if (String(url).endsWith('/v2/account/settings')) {
        return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      }
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
      throw new Error(`Unexpected Home HTTP boundary: ${url}`);
    });
    // The Node SDK uses Undici. Hold the response at the real Home HTTP boundary.
    const dispatched = Promise.withResolvers<IncomingMessage>();
    const closed = Promise.withResolvers<void>();
    const requests: string[] = [];
    const home = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      if (request.method !== 'POST' || request.url !== '/v1/actions/session.goal.get') {
        response.writeHead(404).end();
        return;
      }
      response.once('close', () => closed.resolve());
      dispatched.resolve(request);
    });
    const { handleToolsCliCommand } = await import('@/cli/commands/tools');
    const cancellation = new AbortController();
    const interruptListeners = process.listenerCount('SIGINT');
    const previousExitCode = process.exitCode;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const args = ['tools', 'call', '--source', 'happier', '--tool', 'session_goal_get', '--args-json', '{}', '--session-id', sessionId];
    home.listen(0, '127.0.0.1');
    let pending: Promise<void> | undefined;
    try {
      await once(home, 'listening');
      const address = home.address();
      if (!address || typeof address === 'string') throw new Error('Missing local Goal Action fixture address');
      const invocation = runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () => handleToolsCliCommand({
        args, rawArgv: ['happier', ...args], terminalRuntime: null, signal: cancellation.signal,
      }));
      pending = invocation;
      const request = await Promise.race([dispatched.promise, invocation.then(() => {
        throw new Error(`Goal tool settled before its Home request: ${String(errors.mock.calls[0]?.[0])}`);
      })]);
      expect(request.headers.authorization).toBe(`Bearer ${credentials.token}`);
      let body = '';
      for await (const chunk of request.setEncoding('utf8')) body += chunk;
      expect(JSON.parse(body)).toMatchObject({ v: 1, input: { sessionId } });
      cancellation.abort();
      await Promise.all([invocation, closed.promise]);
      expect(requests).toEqual([`GET ${ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1}`, 'POST /v1/actions/session.goal.get']);
      expect(io).not.toHaveBeenCalled();
      expect(process.listenerCount('SIGINT')).toBe(interruptListeners);
    } finally {
      cancellation.abort();
      const stopped = new Promise<void>(resolve => home.close(() => resolve()));
      home.closeAllConnections();
      await Promise.all([pending, stopped]);
      process.exitCode = previousExitCode;
    }
  });

  it('keeps active Goal receipts within the caller lifetime instead of the generic Session RPC cutoff', async () => {
    const sessionId = 'c123456789012345678901234';
    const credentials = { token: 'goal-token', encryption: null };
    const session = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true,
      machineId: 'goal-machine', metadata: JSON.stringify({ machineId: 'goal-machine', path: '/repo' }) });
    await updateMachineRegistration(() => ({ machineId: 'goal-machine' }));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      }
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
      throw new Error(`Unexpected Home HTTP boundary: ${url}`);
    });
    const owner = createCliActionDeps({ token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null });
    vi.useFakeTimers();
    for (const [operation, method] of [
      ['set', SESSION_RPC_METHODS.SESSION_GOAL_SET],
      ['get', SESSION_RPC_METHODS.SESSION_GOAL_GET],
      ['clear', SESSION_RPC_METHODS.SESSION_GOAL_CLEAR],
    ] as const) {
      const abort = new AbortController();
      const waitForDispatch = holdNextRpcAcknowledgement();
      let settled = false;
      const result = (operation === 'set'
        ? owner.sessionGoalSet!({ sessionId, objective: 'Finish', signal: abort.signal })
        : operation === 'get'
          ? owner.sessionGoalGet!({ sessionId, signal: abort.signal })
          : owner.sessionGoalClear!({ sessionId, signal: abort.signal }))
        .finally(() => { settled = true; });
      try {
        const { socket, acknowledge } = await waitForDispatch(result);
        await vi.advanceTimersByTimeAsync(31_000);
        expect(settled, operation).toBe(false);
        acknowledge({ ok: true, result: { workState: null } });
        expect(await result).toEqual({ workState: null });
        expect(socket.emitted).toMatchObject([{ event: 'rpc-call', data: { method: `${sessionId}:${method}`, timeoutMs: null } }]);
      } finally {
        abort.abort();
        await result.catch(() => undefined);
      }
    }
    const abort = new AbortController();
    const waitForDispatch = holdNextRpcAcknowledgement();
    const cancelled = owner.sessionGoalGet!({ sessionId, signal: abort.signal });
    try {
      const { socket } = await waitForDispatch(cancelled);
      const [call] = socket.emitted;
      expect(call).toMatchObject({ event: 'rpc-call', data: { method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_GOAL_GET}` } });
      expect(call.data.requestId).toBeTypeOf('string');
      abort.abort();
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      expect(socket.emitted.slice(1)).toEqual([{ event: 'rpc-cancel', data: { requestId: call.data.requestId } }]);
    } finally {
      abort.abort();
      await cancelled.catch(() => undefined);
    }
  });
});

describe('permission-response lifetime through the CLI Action owner', () => {
  const sessionId = 'c123456789012345678901234';
  const machineId = 'permission-machine';
  const requestId = 'exec-permission-1';
  const turnId = 'native-turn-permission-1';

  function createPermissionExecutor(mode: 'plain' | 'e2ee' = 'plain') {
    const key = new Uint8Array(32).fill(4);
    const credentials = { token: 'permission-account-token', encryption: mode === 'plain'
      ? null : { type: 'legacy' as const, secret: key } };
    const content: SocketRpcContent = mode === 'plain' ? { mode } : { mode, cipher: {
      encryptRaw: async value => encodeBase64(encrypt(key, 'legacy', value)),
      decryptRaw: async value => decrypt(key, 'legacy', decodeBase64(value)),
    } };
    const metadata = { machineId, path: '/repo' };
    const session = createSessionRecordFixture({ id: sessionId, machineId, encryptionMode: mode, active: true,
      metadata: mode === 'plain' ? JSON.stringify(metadata) : encodeBase64(encrypt(key, 'legacy', metadata)) });
    // Only Home HTTP and Socket.IO are replaced; the Action, target resolution,
    // permission payload producer and response codec remain real.
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode }) };
      }
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session } };
      if (String(url).endsWith(`/v1/machines/${machineId}`)) {
        expect(config?.headers?.Accept).toBe('application/json;happier-machine-projection=host-facts');
        return { status: 200, data: { machine: {
          id: machineId, kind: 'persistent', active: true, activeAt: Date.now(),
          revokedAt: null, replacedByMachineId: null, managedMachineRef: null, managedInputRuntime: null,
        } } };
      }
      throw new Error(`Unexpected Home HTTP boundary: ${url}`);
    });
    const dispatch = Promise.withResolvers<FakeSocket>();
    configureNextSocket = socket => {
      socket.ackMode = 'never';
      socket.onEmit = () => dispatch.resolve(socket);
    };
    const executor = createActionExecutor(createCliActionDeps({ token: credentials.token, credentials,
      sessionId, ...(mode === 'plain' ? { mode, ctx: null } : { mode, ctx: { encryptionKey: key, encryptionVariant: 'legacy' as const } }) }));
    const waitForDispatch = async (actionId: 'session.permission.respond' | 'session.user_action.answer',
      pending: ReturnType<typeof executor.execute>) => {
      const socket = await Promise.race([dispatch.promise, pending.then(outcome => {
        throw new Error(`${actionId} settled before RPC dispatch (${outcome.ok ? 'success' : outcome.errorCode})`);
      })]);
      expect(socket.emitted).toMatchObject([{ event: 'rpc-call', data: { method: `${sessionId}:${actionId}` } }]);
      const acknowledge = socket.delayedAck;
      if (!acknowledge) throw new Error('RPC dispatch did not install an acknowledgement callback');
      return { socket, packet: socket.emitted[0]!.data, acknowledge };
    };
    return { executor, content, key, waitForDispatch };
  }

  function respond(executor: ReturnType<typeof createActionExecutor>, actionId: 'session.permission.respond' | 'session.user_action.answer', signal: AbortSignal) {
    return executor.execute(actionId, { sessionId, requestId, ...(actionId === 'session.permission.respond'
      ? { decision: 'allow', turnId } : { decision: 'approve' }) }, {
      surface: 'cli', authority: 'present_user', signal,
      // This Account allows its own CLI permission answers; exercise the reply
      // lifetime after policy admission, including affirmative decisions.
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['cli'] } }),
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    nextRpcAck = null;
    nextSocket = null;
    configureNextSocket = null;
  });

  it.each([
    ['session.permission.respond', 'plain'],
    ['session.permission.respond', 'e2ee'],
    ['session.user_action.answer', 'plain'],
  ] as const)('waits for a delayed exact %s %s receipt without resending', async (actionId, mode) => {
    const { executor, content, waitForDispatch } = createPermissionExecutor(mode);
    vi.useFakeTimers();
    const cancellation = new AbortController();
    let settled = false;
    const pending = respond(executor, actionId, cancellation.signal).then(result => { settled = true; return result; });
    try {
      const { socket, packet, acknowledge } = await waitForDispatch(actionId, pending);
      // The incident's runner acknowledged after 31,759 ms, beyond the CLI's
      // implicit 20-second cutoff and the relay's legacy 30-second default.
      await vi.advanceTimersByTimeAsync(31_759);
      expect(settled, 'A pending permission response is not a failed decision').toBe(false);
      const decoded = await socketRpcCodec.decodeRequestParams(content, packet.params, packet.method);
      expect(decoded.params).toMatchObject({ id: requestId, approved: true,
        ...(actionId === 'session.permission.respond' ? { turnId } : {}) });
      acknowledge({ ok: true, result: await socketRpcCodec.encodeResponse(content, undefined, decoded.callId) });
      expect(await pending).toEqual({ ok: true, result: { ok: true }, automationNotices });
      expect(packet.timeoutMs).toBeNull();
      expect(io).toHaveBeenCalledTimes(1);
      expect(socket.emitted.map(call => call.event)).toEqual(['rpc-call']);
    } finally {
      cancellation.abort();
      await pending;
    }
  });

  it.each(['session.permission.respond', 'session.user_action.answer'] as const)(
    'retires an unanswered %s wait with typed cancellation and no resend', async actionId => {
      const { executor, waitForDispatch } = createPermissionExecutor();
      const cancellation = new AbortController();
      const pending = respond(executor, actionId, cancellation.signal);
      try {
        const { socket, packet, acknowledge } = await waitForDispatch(actionId, pending);
        cancellation.abort();
        expect(await pending).toMatchObject({ ok: false, errorCode: 'SOCKET_RPC_ABORTED' });
        acknowledge({ ok: true, result: null });
        expect(socket.emitted.slice(1)).toEqual([{ event: 'rpc-cancel', data: { requestId: packet.requestId } }]);
        expect(io).toHaveBeenCalledTimes(1);
      } finally {
        cancellation.abort();
        await pending;
      }
    },
  );

  it.each(['written', 'refused'] as const)('reports an encrypted custom answer when settlement is %s', async settlement => {
    const { executor, content, key, waitForDispatch } = createPermissionExecutor('e2ee');
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: sessionId, scopeKind: 'session',
      encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'legacy', logger: () => {} });
    let agentState: AgentState = { requests: { [requestId]: {
      createdAt: 100, tool: 'AskUserQuestion', kind: 'user_action',
      arguments: { questions: [{ question: 'Revision?', options: [{ label: 'Keep' }],
        multiSelect: false, required: true, allowCustom: true }] },
    } }, completedRequests: {} };
    const writeState = async (update: (state: AgentState) => AgentState) => {
      const next = update(agentState);
      if (settlement === 'refused' && next.completedRequests?.[requestId]) {
        throw new RpcError('Settlement refused', 'permission_request_not_found');
      }
      agentState = next;
    };
    new ProviderEnforcedPermissionHandler({ sessionId, rpcHandlerManager,
      getAgentStateSnapshot: () => agentState, getMetadataSnapshot: () => null,
      updateAgentState: writeState, updateAgentStateRequestSettlement: writeState,
    } as never, { logPrefix: '[Question settlement fixture]' });

    const cancellation = new AbortController();
    const pending = executor.execute('session.user_action.answer', { sessionId, requestId,
      answers: [{ question: 'Revision?', values: [], freeText: 'Fixture revision' }],
    }, { surface: 'cli', authority: 'present_user', signal: cancellation.signal });
    try {
      const { packet, acknowledge } = await waitForDispatch('session.user_action.answer', pending);
      const decoded = await socketRpcCodec.decodeRequestParams(content, packet.params, packet.method);
      expect(decoded.params).toMatchObject({ answerDetails: { 'Revision?': { freeText: 'Fixture revision' } } });
      // Home has authenticated the person. The target handler, storage transition and encrypted reply are real.
      const response = await rpcHandlerManager.handleRequest({ method: packet.method, params: packet.params,
        callerAuthority: 'present_user', authorization: { kind: 'session.permission.respond', sessionId,
          actor: { kind: 'accountUser', accountId: 'fixture-account', relationship: 'owner' } },
      }, undefined, 'authenticated_home_socket');
      acknowledge(projectSocketRpcTargetAcknowledgementV1(response));

      const outcome = await pending;
      if (settlement === 'written') {
        expect(outcome).toEqual({ ok: true, result: { ok: true }, automationNotices });
        expect(agentState.requests?.[requestId]).toBeUndefined();
        expect(agentState.completedRequests?.[requestId]).toMatchObject({
          answerDetails: { 'Revision?': { freeText: 'Fixture revision' } },
        });
      } else {
        expect(outcome).toMatchObject({ ok: false, errorCode: 'permission_request_not_found',
          failureCause: { phase: 'rpc.handler', errorCode: 'permission_request_not_found' } });
        expect(agentState.requests?.[requestId]).toBeDefined();
        expect(agentState.completedRequests?.[requestId]).toBeUndefined();
      }
    } finally {
      cancellation.abort();
      await pending;
    }
  });

  it.each(['session.permission.respond', 'session.user_action.answer'] as const)(
    'reports a disconnected %s as outcome unknown without resending', async actionId => {
      const { executor, waitForDispatch } = createPermissionExecutor();
      const cancellation = new AbortController();
      const pending = respond(executor, actionId, cancellation.signal);
      try {
        const { socket } = await waitForDispatch(actionId, pending);
        socket.trigger('disconnect', 'transport close');
        expect(await pending).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
        expect(socket.emitted.map(call => call.event)).toEqual(['rpc-call']);
        expect(io).toHaveBeenCalledTimes(1);
      } finally {
        cancellation.abort();
        await pending;
      }
    },
  );
});

describe('current-turn cancellation through the CLI Action owner', () => {
  const sessionId = 'c000000000000000000000000';
  const home = { serverId: 'cancel-home', serverHttpBaseUrl: 'https://cancel-home.test' };
  const credentials = { token: 'account-token', encryption: null };
  const currentness = { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
  const session = { id: sessionId, seq: 0, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
    encryptionMode: 'plain', metadata: '{}', metadataVersion: 0, dataEncryptionKey: null,
    agentState: null, agentStateVersion: 0 };
  const harness = () => createCliActionExecutorHarness({ token: credentials.token, credentials,
    sessionId: 'construction-session', mode: 'plain', ctx: null, ...home });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    nextRpcAck = null;
    nextSocket = null;
    configureNextSocket = null;
  });

  it.each(['plain', 'e2ee'] as const)('retains compact notes and native refusal through the %s socket codec', async mode => {
    const secret = new Uint8Array(32).fill(4);
    const encryptedCredentials = { token: credentials.token, encryption: { type: 'legacy' as const, secret } };
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { ...currentness, mode } };
      if (String(url).endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: mode === 'plain' ? session : {
        ...session, encryptionMode: 'e2ee', metadata: encodeBase64(encrypt(secret, 'legacy', {})),
      } } };
      throw new Error(`Unexpected Home HTTP boundary: ${url}`);
    });
    nextRpcAck = async (request: { method: string; params: unknown }) => {
      const content: SocketRpcContent = mode === 'plain' ? { mode } : { mode, cipher: {
        encryptRaw: async value => encodeBase64(encrypt(secret, 'legacy', value)),
        decryptRaw: async value => decrypt(secret, 'legacy', decodeBase64(value)),
      } };
      const decoded = await socketRpcCodec.decodeRequestParams(content, request.params, request.method);
      expect(request.method).toBe(`${sessionId}:session-compact`);
      expect(decoded.params).toEqual({ instructions: 'Preserve the API decision' });
      return { ok: true, result: await socketRpcCodec.encodeResponse(content,
        { ok: false, errorCode: 'compact_instructions_not_supported', error: 'compact_instructions_not_supported' }, decoded.callId) };
    };
    const owner = createCliActionExecutorHarness({ token: credentials.token,
      credentials: mode === 'plain' ? credentials : encryptedCredentials, sessionId, ...home,
      ...(mode === 'plain' ? { mode, ctx: null } : { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } }) });
    const outcome = await owner.executor.execute('session.compact', { sessionId, instructions: '  Preserve the API decision  ' }, {
      authority: 'account_automation', surface: 'agent', defaultSessionId: sessionId,
    });
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: false, errorCode: 'compact_instructions_not_supported' });
    expect(vi.mocked(io).mock.calls.at(-1)?.[1]?.auth).toMatchObject({ authorityCeiling: 'account_automation' });
  });

  it.each(['plain', 'e2ee'] as const)('projects an acknowledged void %s abort as a requested cancellation result', async mode => {
    // The host abort callback has no return value; only its Socket.IO ACK is substituted.
    const secret = new Uint8Array(32).fill(4);
    const encryptedCredentials = { token: credentials.token, encryption: { type: 'legacy' as const, secret } };
    const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Unexpected Home HTTP boundary'));
    http.mockResolvedValueOnce({ status: 200, data: { ...currentness, mode } })
      .mockResolvedValueOnce({ status: 200, data: { session: mode === 'plain' ? session : {
        ...session, encryptionMode: 'e2ee', metadata: encodeBase64(encrypt(secret, 'legacy', {})),
      } } });
    nextRpcAck = async (request: { method: string; params: unknown }) => {
      const content: SocketRpcContent = mode === 'plain' ? { mode } : { mode, cipher: {
        encryptRaw: async value => encodeBase64(encrypt(secret, 'legacy', value)),
        decryptRaw: async value => decrypt(secret, 'legacy', decodeBase64(value)),
      } };
      const decoded = await socketRpcCodec.decodeRequestParams(content, request.params, request.method);
      return { ok: true, result: await socketRpcCodec.encodeResponse(content, undefined, decoded.callId) };
    };
    const owner = createCliActionExecutorHarness({ token: credentials.token,
      credentials: mode === 'plain' ? credentials : encryptedCredentials, sessionId, ...home,
      ...(mode === 'plain' ? { mode, ctx: null } : { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } }) });
    expect(await owner.executor.execute('session.turn.cancel', { sessionId }, {
      authority: 'present_user', surface: 'cli',
    })).toEqual({ ok: true, result: { requested: true }, automationNotices });
  });

  it.each([
    { authority: 'account_automation', surface: 'agent' },
    { authority: 'present_user', surface: 'cli' },
  ] as const)('cancels only the selected turn while retaining $authority at the real socket boundary', async ({ authority, surface }) => {
    // Only Home HTTP and Socket.IO are replaced; resolution, admission and codecs stay real.
    const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Unexpected Home HTTP boundary'));
    http.mockResolvedValueOnce({ status: 200, data: currentness })
      .mockResolvedValueOnce({ status: 200, data: { session } });
    nextRpcAck = { ok: true, result: undefined };
    const signal = new AbortController().signal;
    expect(await harness().executor.execute('session.turn.cancel', { sessionId }, {
      authority, surface, signal, ...(surface === 'agent' ? { defaultSessionId: sessionId } : {}),
    }))
      .toEqual({ ok: true, result: { requested: true }, automationNotices });
    expect(http.mock.calls.map(([url]) => url)).toEqual([
      `${home.serverHttpBaseUrl}/v1/account/encryption/currentness`,
      `${home.serverHttpBaseUrl}/v2/sessions/${sessionId}`,
    ]);
    expect(http.mock.calls.map(([, config]) => config?.signal && config.signal.aborted)).toEqual([false, false]);
    expect(nextSocket?.emitted.filter(call => call.event === 'rpc-call').map(call => call.data))
      .toEqual([expect.objectContaining({ method: `${sessionId}:abort`, params: { reason: expect.any(String) } })]);
    expect(vi.mocked(io).mock.calls.at(-1)?.[0]).toBe(new URL(home.serverHttpBaseUrl).href);
    expect(vi.mocked(io).mock.calls.at(-1)?.[1]?.auth).toMatchObject({ token: credentials.token,
      ...(authority === 'account_automation' ? { authorityCeiling: 'account_automation' } : {}) });
    if (authority === 'present_user') expect(vi.mocked(io).mock.calls.at(-1)?.[1]?.auth).not.toHaveProperty('authorityCeiling');
  });

  it('withdraws before RPC dispatch when cancellation occurs during Home resolution', async () => {
    const controller = new AbortController();
    const currentnessResponse = Promise.withResolvers<{ status: number; data: typeof currentness }>();
    let httpSignal: AbortSignal | undefined;
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      if (url === `${home.serverHttpBaseUrl}/v1/account/encryption/currentness`) {
        if (!(config?.signal instanceof AbortSignal)) throw new Error('Currentness HTTP request is not cancellable');
        httpSignal = config.signal;
        return await currentnessResponse.promise;
      }
      if (url === `${home.serverHttpBaseUrl}/v2/sessions/${sessionId}`) {
        return { status: 200, data: { session } };
      }
      throw new Error(`Unexpected Home HTTP boundary: ${url}`);
    });
    const pending = harness().executor.execute('session.turn.cancel', { sessionId }, {
      surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId, signal: controller.signal,
    });
    try {
      // The HTTP read is in flight when the Action withdraws its only waiter.
      await vi.waitFor(() => expect(httpSignal?.aborted).toBe(false));
      controller.abort();
      expect(await pending).toMatchObject({ ok: false, errorCode: 'cancelled' });
      expect(httpSignal?.aborted).toBe(true);
      expect(io).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      currentnessResponse.resolve({ status: 200, data: currentness });
      await pending;
    }
  });

  it.each(['session.turn.cancel', 'session.compact'] as const)('carries the admitted external %s proof to the exact payload', async actionId => {
    const key = installationKeyPairFixture(new Uint8Array(32).fill(7));
    const target = { kind: 'session' as const, sessionId };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', installationRecipient: installationRecipientAnswerFixture(key, 'installation'), binding: {
      serverIdentityId: 'home', accountId: 'account', custodianAccountId: 'account', installationId: 'installation', principalId: 'account',
      credentialId: '11111111-1111-4111-8111-111111111111', machineId: 'machine',
      actionId, requestId: 'cancel-request', requestEnvelopeDigest: 'A'.repeat(43),
      target, grant: API_TOKEN_FULL_GRANT_V1,
    } });
    const context: ActionExecutorContext = { authority: 'account_automation', surface: 'api',
      externalActionTarget: target, externalActionExecutionAuthorization: authorization };
    const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Unexpected Home HTTP boundary'));
    http.mockResolvedValueOnce({ status: 200, data: currentness })
      .mockResolvedValueOnce({ status: 200, data: { session } });
    const result = actionId === 'session.compact' ? { status: 'admitted' } : null;
    nextRpcAck = { ok: true, result };
    const owner = createCliActionExecutorHarness({ token: credentials.token, credentials,
      sessionId: 'construction-session', mode: 'plain', ctx: null, ...home, serverIdentityId: 'home',
      externalActionMachineRequestPrivateKey: key.secretKey, externalActionMachineInstallationId: 'installation' });
    const control = actionId === 'session.compact' ? owner.deps.sessionCompact : owner.deps.sessionTurnCancel;
    expect(await control?.({ sessionId, serverId: home.serverId, context }))
      .toEqual(result);
    const payload = nextSocket?.emitted.find(call => call.event === 'rpc-call')?.data;
    expect(payload).toMatchObject({ method: `${sessionId}:${actionId === 'session.compact' ? 'session-compact' : 'abort'}`, externalActionExecution: {
      authorization, target, effectActionId: actionId,
    } });
    const signed = { authorizationToken: authorization.token, effectActionId: actionId, target,
      installationId: 'installation', event: 'rpc-call', method: payload.method, requestId: payload.requestId,
      params: payload.params, publicKey: key.publicKey, signature: payload.externalActionExecution.machineSignature };
    expect(verifyExternalActionMachineRpcRequestV1(signed)).toBe(true);
    expect(verifyExternalActionMachineRpcRequestV1({ ...signed, params: { reason: 'tampered' } })).toBe(false);
    expect(http.mock.calls.every(([, config]) => config?.headers?.Authorization !== `Bearer ${credentials.token}`)).toBe(true);
  });

  it.each(['session.turn.cancel', 'session.compact'] as const)('refuses another Home and an unsigned external %s effect before reading or dispatching', async actionId => {
    const http = vi.spyOn(axios, 'get').mockRejectedValue(new Error('Unexpected Home HTTP boundary'));
    const deps = harness().deps;
    const cancel = actionId === 'session.compact' ? deps.sessionCompact : deps.sessionTurnCancel;
    expect(cancel).toBeTypeOf('function');
    expect(await cancel!({ sessionId, serverId: 'other-home', context: { authority: 'account_automation' } }))
      .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
    const target = { kind: 'session' as const, sessionId };
    expect(await cancel!({ sessionId, serverId: home.serverId, context: {
      authority: 'account_automation', surface: 'api', externalActionTarget: target,
      externalActionExecutionAuthorization: { v: 1, token: 'home-proof', binding: {
        serverIdentityId: 'home', accountId: 'account', custodianAccountId: 'account', installationId: 'installation', principalId: 'account',
        credentialId: '11111111-1111-4111-8111-111111111111', machineId: 'machine',
        actionId, requestId: 'cancel-request', requestEnvelopeDigest: 'A'.repeat(43),
        target, grant: API_TOKEN_FULL_GRANT_V1,
      } },
    } })).toMatchObject({ ok: false, errorCode: 'not_authenticated' });
    expect(http).not.toHaveBeenCalled();
    expect(io).not.toHaveBeenCalled();
  });
});

describe('execution wait transport recovery', () => {
  const terminal = {
    ok: true, status: 'succeeded', result: { run: {
      runId: 'run-original', callId: 'run-call', sidechainId: 'run-sidechain', intent: 'plan',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'workspace_write',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
    } },
  };
  it('returns an Action observation timeout and permits a later wait on the same run', async () => {
    vi.useFakeTimers();
    const sessionId = 'c000000000000000000000000';
    const http = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return {
        status: 200, data: createAccountEncryptionCurrentnessFixture(),
      };
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
        createSessionRecordFixture({ id: sessionId, active: true, encryptionMode: 'plain',
          machineId: 'wait-machine', metadata: JSON.stringify({ machineId: 'wait-machine' }) }),
      } };
      throw new Error(`Unexpected Home HTTP boundary: ${url}`);
    });
    const waitForDispatch = holdNextRpcAcknowledgement();
    const credentials = { token: 'wait-token', encryption: null };
    const executor = createActionExecutor(createCliActionDeps({
      token: credentials.token, credentials, sessionId, mode: 'plain', ctx: null,
    }));
    const cancellation = new AbortController();
    const observing = executor.execute('execution.run.wait', {
      sessionId, runId: 'run-original', timeoutSeconds: 1,
    }, { surface: 'cli', authority: 'present_user', signal: cancellation.signal });
    try {
      await waitForDispatch(observing);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await observing).toMatchObject({ ok: false, errorCode: 'observation_timeout' });
      configureNextSocket = null;
      nextRpcAck = { ok: true, result: terminal };
      expect(await executor.execute('execution.run.wait', { sessionId, runId: 'run-original' },
        { surface: 'cli', authority: 'present_user' })).toEqual({ ok: true, result: terminal });
      expect(vi.mocked(io).mock.results.flatMap(result => (result.value as FakeSocket).emitted)
        .filter(call => call.event === 'rpc-call')).toMatchObject([
        { data: { method: `${sessionId}:execution.run.wait`, params: { runId: 'run-original' } } },
        { data: { method: `${sessionId}:execution.run.wait`, params: { runId: 'run-original' } } },
      ]);
    } finally {
      cancellation.abort();
      await observing.catch(() => undefined);
      http.mockRestore();
    }
  });
  it.each([
    { condition: 'change', retentionPolicy: 'ephemeral', timeoutMs: null },
    { condition: 'needs_attention', retentionPolicy: 'ephemeral', timeoutMs: 1_000 },
    { condition: 'needs_attention', retentionPolicy: 'resumable', timeoutMs: null },
  ] as const)('refuses a terminal-only $retentionPolicy reply to $condition with timeout $timeoutMs', async ({
    condition, retentionPolicy, timeoutMs,
  }) => {
    nextRpcAck = { ok: true, result: { ...terminal, result: { run: { ...terminal.result.run, retentionPolicy } } } };
    await expect(waitForExecutionRun({ token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null,
      runId: 'run-original', timeoutMs, condition,
    })).resolves.toMatchObject({ ok: false, code: 'execution_run_wait_result_invalid' });
    expect(nextSocket?.emitted.filter((call) => call.event === 'rpc-call').map((call) => call.data.method))
      .toEqual(['sess_1:execution.run.wait']);
  });
  it('accepts a terminal reply to an unbounded attention wait for an ephemeral Run', async () => {
    nextRpcAck = { ok: true, result: terminal };
    await expect(waitForExecutionRun({ token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null,
      runId: 'run-original', timeoutMs: null, condition: 'needs_attention',
    })).resolves.toEqual(terminal);
    expect(nextSocket?.emitted.filter((call) => call.event === 'rpc-call').map((call) => call.data.method))
      .toEqual(['sess_1:execution.run.wait']);
  });
  it('streams passive snapshots, parks while quiet and resnapshots the same run after reconnect', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    configureNextSocket = (socket) => { sockets.push(socket); socket.ackMode = 'never'; };
    const abort = new AbortController();
    const snapshots: unknown[] = [];
    const watching = watchExecutionRun({ token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null,
      runId: 'run-original', timeoutMs: null, signal: abort.signal, onSnapshot: (value) => { snapshots.push(value); },
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    const running = { run: { ...terminal.result.run, status: 'running', finishedAtMs: undefined } };
    sockets[0]?.delayedAck?.({ ok: true, result: { ok: true, status: 'running', disposition: 'snapshot', result: running } });
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots).toEqual([running]);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]?.emitted).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sockets[0]?.emitted).toHaveLength(2); // One parked change RPC, no periodic gets.
    sockets[0]?.trigger('disconnect', 'transport close');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets).toHaveLength(2);
    expect(sockets[1]?.emitted[0]?.data.params).toMatchObject({ runId: 'run-original', condition: 'change', after: running });
    expect(vi.mocked(io).mock.calls.every(([, options]) => typeof options?.auth === 'object'
        && options.auth.clientPurpose === 'scoped-rpc')).toBe(true);
    sockets[1]?.delayedAck?.({ ok: true, result: { ok: true, status: 'succeeded', disposition: 'snapshot', result: terminal.result } });
    await vi.advanceTimersByTimeAsync(0);
    expect(snapshots).toEqual([running, terminal.result]);
    abort.abort();
    expect(await watching).toMatchObject({ name: 'AbortError' });
    expect(sockets.flatMap((socket) => socket.emitted).filter((call) => call.event === 'rpc-call')
      .every((call) => call.data.method === 'sess_1:execution.run.wait')).toBe(true);
    expect(sockets.every((socket) => socket.listenerCount('disconnect') === 0)).toBe(true);
  });
  it('preserves snapshot output backpressure across reconnect', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    configureNextSocket = (socket) => { sockets.push(socket); socket.ackMode = 'never'; };
    const abort = new AbortController();
    let releaseOutput = () => {};
    const output = new Promise<void>((resolve) => { releaseOutput = resolve; });
    const snapshots: unknown[] = [];
    const watching = watchExecutionRun({ token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null,
      runId: 'run-original', timeoutMs: null, signal: abort.signal,
      onSnapshot: async (value) => { snapshots.push(value); await output; },
    }).catch((error: unknown) => error);
    try {
      await vi.advanceTimersByTimeAsync(0);
      sockets[0]?.delayedAck?.({ ok: true, result: { ...terminal, disposition: 'snapshot' } });
      await vi.advanceTimersByTimeAsync(0);
      expect(snapshots).toEqual([terminal.result]);
      sockets[0]?.trigger('disconnect', 'transport close');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(sockets).toHaveLength(2);
      expect(sockets[1]?.emitted).toHaveLength(0);
      releaseOutput();
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets[1]?.emitted[0]?.data.params).toMatchObject({ after: terminal.result, condition: 'change' });
    } finally { releaseOutput(); abort.abort(); await watching; }
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    nextRpcAck = null;
    nextSocket = null;
    configureNextSocket = null;
  });

  it.each(['before submission', 'after submission', 'before terminal acknowledgement'] as const)(
    'reattaches the original run after disconnect %s', async (phase) => {
      vi.useFakeTimers();
      const sockets: FakeSocket[] = [];
      configureNextSocket = (socket) => {
        sockets.push(socket);
        if (sockets.length === 1) {
          socket.rejectAcksOnDisconnect = false;
          socket.ackMode = 'never';
          socket.disconnectAfterConnect = phase === 'before submission';
          if (phase === 'before terminal acknowledgement') {
            socket.onEmit = () => socket.trigger('disconnect', 'transport close');
          }
        } else {
          nextRpcAck = { ok: true, result: terminal };
        }
      };
      const result = waitForExecutionRun({
        token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null, runId: 'run-original', timeoutMs: null,
      }).catch((error: unknown) => error);
      if (phase === 'after submission') {
        await vi.advanceTimersByTimeAsync(0);
        expect(sockets[0]?.emitted.some((item) => item.event === 'rpc-call')).toBe(true);
        sockets[0]?.trigger('disconnect', 'transport close');
      }
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(result).resolves.toEqual(terminal);
      const calls = sockets.flatMap((socket) => socket.emitted.filter((item) => item.event === 'rpc-call'));
      expect(calls.length).toBe(phase === 'before submission' ? 1 : 2);
      expect(calls.every((item) => item.data.method === 'sess_1:execution.run.wait'
        && item.data.params.runId === 'run-original')).toBe(true);
      expect(sockets.every((socket) => socket.listenerCount('disconnect') === 0)).toBe(true);
    },
  );

  it('detaches a cancelled waiter while a sibling waits on the same run', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    configureNextSocket = (socket) => { sockets.push(socket); socket.ackMode = 'never'; };
    const cancelled = new AbortController();
    const first = waitForExecutionRun({
      token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null, runId: 'run-original', timeoutMs: null,
      signal: cancelled.signal,
    }).catch((error: unknown) => error);
    const second = waitForExecutionRun({
      token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null, runId: 'run-original', timeoutMs: null,
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    cancelled.abort();
    expect(await first).toMatchObject({ name: 'AbortError' });
    expect(sockets[1]?.disconnectCalls).toBe(0);
    sockets[1]?.trigger('disconnect', 'transport close');
    configureNextSocket = (socket) => { sockets.push(socket); nextRpcAck = { ok: true, result: terminal }; };
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(second).resolves.toEqual(terminal);
    expect(sockets.flatMap((socket) => socket.emitted).some((item) => item.data?.method?.includes('start'))).toBe(false);
  });

  it('settles an active RPC observation when replacement socket construction fails', async () => {
    vi.useFakeTimers();
    configureNextSocket = socket => { socket.ackMode = 'never'; };
    const controller = new AbortController();
    let failure: unknown;
    const observation = callSessionRpc({
      token: 'token', sessionId: 'sess_1', mode: 'plain', method: SESSION_RPC_METHODS.EXECUTION_RUN_WAIT,
      request: { runId: 'run-original' }, reattachOnReconnect: {}, timeoutMs: null, signal: controller.signal,
    }).catch(error => { failure = error; });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(nextSocket?.delayedAck).toBeTypeOf('function');
      vi.mocked(io).mockImplementationOnce(() => { throw new Error('test replacement RPC socket failed'); });
      nextSocket?.trigger('disconnect', 'transport close');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(failure).toMatchObject({ code: 'action_failed', retryable: false });
    } finally {
      controller.abort();
      await observation;
    }
  });

  it('discards a late acknowledgement from the disconnected observation', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    configureNextSocket = (socket) => {
      sockets.push(socket);
      if (sockets.length === 1) { socket.ackMode = 'never'; socket.rejectAcksOnDisconnect = false; }
      else nextRpcAck = { ok: true, result: terminal };
    };
    let settled = false;
    const result = waitForExecutionRun({
      token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null, runId: 'run-original', timeoutMs: null,
    }).then((value) => { settled = true; return value; });
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]?.trigger('disconnect', 'transport close');
    sockets[0]?.delayedAck?.({ ok: true, result: {
      ...terminal, status: 'failed', result: { run: { ...terminal.result.run, status: 'failed' } },
    } });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toEqual(terminal);
  });

  it('preserves the remaining observation budget and accepts terminal custody before the deadline', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    configureNextSocket = (socket) => {
      sockets.push(socket);
      if (sockets.length === 1) { socket.ackMode = 'never'; socket.rejectAcksOnDisconnect = false; }
      else nextRpcAck = { ok: true, result: terminal };
    };
    const result = waitForExecutionRun({
      token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null, runId: 'run-original', timeoutMs: 5_000,
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(2_000);
    sockets[0]?.trigger('disconnect', 'transport close');
    await vi.advanceTimersByTimeAsync(2_000);
    const calls = sockets.flatMap((socket) => socket.emitted.filter((item) => item.event === 'rpc-call'));
    await expect(result).resolves.toEqual(terminal);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.data.params.timeoutSeconds).toBeGreaterThan(0);
    expect(calls[1]?.data.params.timeoutSeconds).toBeLessThanOrEqual(3);
  });

  it.each(['before connection', 'after submission', 'during output backpressure'] as const)(
    'expires the finite observation %s without inventing Run state or replaying work', async (phase) => {
      vi.useFakeTimers();
      const sockets: FakeSocket[] = [];
      configureNextSocket = (socket) => {
        sockets.push(socket);
        socket.ackMode = 'never';
        socket.rejectAcksOnDisconnect = false;
        if (phase === 'before connection' || sockets.length > 1) socket.connectError = new Error('offline');
      };
      const abort = new AbortController();
      let releaseOutput = () => {};
      const output = new Promise<void>((resolve) => { releaseOutput = resolve; });
      let settled = false;
      const snapshots: unknown[] = [];
      const observing = waitForExecutionRun({ token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null,
        runId: 'run-original', timeoutMs: 5_000, signal: abort.signal,
        ...(phase === 'during output backpressure' ? { onSnapshot: async (value: unknown) => { snapshots.push(value); await output; } } : {}),
      }).catch((error: unknown) => error).then((value) => { settled = true; return value; });
      try {
        await vi.advanceTimersByTimeAsync(0);
        if (phase === 'during output backpressure') {
          sockets[0]?.delayedAck?.({ ok: true, result: { ...terminal, disposition: 'snapshot' } });
          await vi.advanceTimersByTimeAsync(0);
          expect(snapshots).toEqual([terminal.result]);
        }
        if (phase !== 'before connection') sockets[0]?.trigger('disconnect', 'transport close');
        await vi.advanceTimersByTimeAsync(4_999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toBe(true);
        const timeout = await observing;
        expect(timeout).toMatchObject({ ok: false, code: 'observation_timeout' });
        expect(timeout).not.toHaveProperty('status');
        expect(timeout).not.toHaveProperty('result');
        // A late reconnect/ACK cannot revive this observer; only observation is ended.
        configureNextSocket = (socket) => { sockets.push(socket); nextRpcAck = { ok: true, result: terminal }; };
        releaseOutput();
        sockets[0]?.delayedAck?.({ ok: true, result: terminal });
        const socketCount = sockets.length;
        await vi.advanceTimersByTimeAsync(10_000);
        expect(sockets).toHaveLength(socketCount);
        expect(sockets.flatMap((socket) => socket.emitted).filter((call) => call.event === 'rpc-call')
          .every((call) => call.data.method === 'sess_1:execution.run.wait')).toBe(true);
        expect(sockets.every((socket) => socket.listenerCount('disconnect') === 0)).toBe(true);
      } finally { releaseOutput(); abort.abort(); await observing; }
    },
  );
  it('expires the same finite observation while its predecessor compatibility snapshot is unavailable', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    configureNextSocket = (socket) => {
      sockets.push(socket);
      if (sockets.length === 1) nextRpcAck = { ok: false, error: 'Method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
      else socket.ackMode = 'never';
    };
    const abort = new AbortController();
    const observing = waitForExecutionRun({ token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null,
      runId: 'run-original', timeoutMs: 5_000, signal: abort.signal,
    }).catch((error: unknown) => error);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(sockets.flatMap((socket) => socket.emitted).filter((call) => call.event === 'rpc-call')
        .map((call) => call.data.method)).toEqual(['sess_1:execution.run.wait', 'sess_1:execution.run.get']);
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(observing).resolves.toMatchObject({ ok: false, code: 'observation_timeout' });
    } finally { abort.abort(); await observing; }
  });

  it('keeps a 30-day direct observation alive until its authored deadline and removes its timer', async () => {
    vi.useFakeTimers();
    const sockets: FakeSocket[] = [];
    configureNextSocket = (socket) => { sockets.push(socket); socket.ackMode = 'never'; };
    const abort = new AbortController();
    const durationMs = 30 * 24 * 60 * 60 * 1_000;
    let settled = false;
    const observing = waitForExecutionRun({ token: 'token', sessionId: 'sess_1', mode: 'plain', ctx: null,
      runId: 'run-original', timeoutMs: durationMs, signal: abort.signal,
    }).catch((error: unknown) => error).then((value) => { settled = true; return value; });
    try {
      await vi.advanceTimersByTimeAsync(durationMs - 1);
      expect(settled).toBe(false);
      expect(sockets).toHaveLength(1);
      expect(sockets[0]?.emitted).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await expect(observing).resolves.toMatchObject({ ok: false, code: 'observation_timeout' });
      expect(vi.getTimerCount()).toBe(0);
    } finally { abort.abort(); await observing; }
  });
});

describe('callSessionRpc (plaintext sessions)', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
    nextRpcAck = null;
    nextSocket = null;
    configureNextSocket = null;
  });

  it('seals the original private caller into the signed Session transition packet at the actual RPC boundary', async () => {
    const key = installationKeyPairFixture(new Uint8Array(32).fill(17));
    const target = { kind: 'session' as const, sessionId: 'sess_1' };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-root', installationRecipient: installationRecipientAnswerFixture(key, 'installation'), binding: {
      accountId: 'account', custodianAccountId: 'account', accountEncryptionMode: 'plain',
      authentication: { kind: 'account', tokenEpoch: 1 }, serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
      actionId: 'session.agent.transition', requestId: 'original', requestEnvelopeDigest: 'a'.repeat(43),
      target: { kind: 'machine', machineId: 'machine' },
    } });
    const invocation = { caller: { kind: 'plugin' as const, pluginId: 'happier.agent.codex', contributionLocalId: 'automation' },
      surface: 'plugin' as const, authority: 'account_automation' as const,
      callerInputConstraints: { models: null, permissionModes: ['default' as const] } };
    const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/profile')) return { status: 200, data: { id: 'account' } };
      if (String(url).endsWith('/v2/account/settings')) return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
      return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    });
    const admitted = await admitRequesterAccountActionContext({ authorization, invocation,
      credentials: { token: 'requester', encryption: null }, serverId: 'profile', serverIdentityId: 'home',
      serverHttpBaseUrl: 'https://transition-home.test', isCurrent: async () => true });
    expect(admitted).not.toBeNull();
    const request = { action: 'enforce', serviceId: 'session.agentTransition', groupId: 'transition' };
    nextRpcAck = { ok: true, result: { status: 'enforced' } };
    try {
      expect(await callSessionRpc({ token: 'requester', sessionId: 'sess_1', mode: 'plain', method: 'session.providerInput.admission',
        request, externalAction: { context: { externalActionExecutionAuthorization: admitted!.authorization, externalActionTarget: target },
          effectActionId: 'session.agent.transition', installationId: 'installation', privateKey: key.secretKey } }))
        .toEqual({ status: 'enforced' });
      const packet = nextSocket?.emitted.find(item => item.event === 'rpc-call')?.data;
      expect(openExternalActionRequesterAccountContextV1({ authorization: packet.externalActionExecution.authorization,
        purpose: { kind: 'machine_rpc', method: 'session.providerInput.admission', params: request },
        machineId: 'machine', installationId: 'installation', serverIdentityId: 'home', installationXWing: installationXWingFixture(key.secretKey),
        includeInvocation: true })?.invocation).toEqual(invocation);
    } finally { await admitted?.dispose(); get.mockRestore(); }
  });

  it.each([
    ['plain', 'session.model.set', 'session.model.transition'],
    ['e2ee', 'session.model.set', 'session.model.transition'],
    ['plain', 'session.permission.respond', 'session.permission.respond'],
    ['e2ee', 'session.user_action.answer', 'session.user_action.answer'],
  ] as const)('binds an external %s %s RPC to its exact payload and refuses missing proof', async (mode, effectActionId, method) => {
    const key = installationKeyPairFixture(new Uint8Array(32).fill(7));
    const target = { kind: 'session' as const, sessionId: 'sess_1' };
    const authorization = { v: 1 as const, token: 'home-proof', installationRecipient: installationRecipientAnswerFixture(key, 'installation'), binding: {
      serverIdentityId: 'home', accountId: 'account', custodianAccountId: 'account', installationId: 'installation', principalId: 'account',
      credentialId: '11111111-1111-4111-8111-111111111111', machineId: 'machine',
      actionId: effectActionId, requestId: 'outer-request', requestEnvelopeDigest: 'A'.repeat(43),
      target, grant: API_TOKEN_FULL_GRANT_V1,
    } };
    const context: ActionExecutorContext = { authority: 'account_automation', surface: 'api',
      externalActionTarget: target, externalActionExecutionAuthorization: authorization };
    const content = mode === 'plain' ? { mode, ctx: null } : { mode, ctx: {
      encryptionKey: new Uint8Array(32).fill(4), encryptionVariant: 'legacy' as const,
    } };
    nextRpcAck = async (request: { method: string; params: unknown }) => {
      const key = new Uint8Array(32).fill(4);
      const rpcContent: SocketRpcContent = mode === 'plain' ? { mode: 'plain' } : { mode: 'e2ee', cipher: {
        encryptRaw: async value => encodeBase64(encrypt(key, 'legacy', value)),
        decryptRaw: async value => decrypt(key, 'legacy', decodeBase64(value)),
      } };
      const decoded = await socketRpcCodec.decodeRequestParams(rpcContent, request.params, request.method);
      return { ok: true, result: await socketRpcCodec.encodeResponse(rpcContent, null, decoded.callId) };
    };
    const input = { token: 'daemon-token', sessionId: target.sessionId, method: `sess_1:${method}`,
      request: { v: 1, selection: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'A' } },
      ...content, externalAction: { context, effectActionId, installationId: 'installation', privateKey: key.secretKey },
    };
    await callSessionRpc(input);
    const payload = nextSocket?.emitted.find((item) => item.event === 'rpc-call')?.data;
    expect(payload.externalActionExecution).toMatchObject({ authorization, target, effectActionId });
    const signed = { authorizationToken: authorization.token, effectActionId, target,
      installationId: 'installation', event: 'rpc-call', method: payload.method, requestId: payload.requestId,
      params: payload.params, publicKey: key.publicKey, signature: payload.externalActionExecution.machineSignature };
    expect(verifyExternalActionMachineRpcRequestV1(signed)).toBe(true);
    expect(verifyExternalActionMachineRpcRequestV1({ ...signed, params: 'tampered' })).toBe(false);
    await expect(callSessionRpc({ ...input, externalAction: { ...input.externalAction,
      context: { authority: 'account_automation', surface: 'api' },
    } })).rejects.toThrow();
    expect(nextSocket?.emitted).toHaveLength(0);
  });

  it('uses a user-scoped caller socket for one-shot runtime RPC calls', async () => {
    const { io } = await import('socket.io-client');
    await callSessionRpc({
      token: 't',
      sessionId: 'sess_1',
      mode: 'plain',
      method: 'sess_1:demo.method',
      request: { a: 1 },
      ctx: null,
    });

    expect(io).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      auth: expect.objectContaining({ token: 't', clientType: 'user-scoped' }),
    }));
  });

  it('sends plaintext params and returns plaintext results when mode=plain', async () => {
    nextRpcAck = null;
    const req = { a: 1 };
    const res = await callSessionRpc({
      token: 't',
      sessionId: 'sess_1',
      mode: 'plain',
      method: 'sess_1:demo.method',
      request: req,
      ctx: null,
    });

    expect(res).toEqual({ echoed: req });
    expect(nextSocket?.emitted[0]?.data.requestId).toEqual(expect.any(String));
    expect(nextSocket?.disconnectCalls).toBe(1);
    expect(nextSocket?.closeCalls).toBe(1);
    expect(nextSocket?.listenerCount('connect')).toBe(0);
    expect(nextSocket?.listenerCount('connect_error')).toBe(0);
    expect(nextSocket?.listenerCount('disconnect')).toBe(0);
  });

  it('throws RpcError with rpcErrorCode when the RPC response includes errorCode', async () => {
    nextRpcAck = {
      ok: false,
      error: 'RPC method not available',
      errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    };

    await expect(
      callSessionRpc({
        token: 't',
        sessionId: 'sess_1',
        mode: 'plain',
        method: 'sess_1:demo.method',
        request: { a: 1 },
        ctx: null,
      }),
    ).rejects.toSatisfy((error: unknown) => readRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
    expect(nextSocket?.disconnectCalls).toBe(1);
    expect(nextSocket?.closeCalls).toBe(1);
  });

  it('carries the protocol Session write context to the relay', async () => {
    await callSessionRpc({
      token: 't', sessionId: 'sess_1', mode: 'plain', ctx: null,
      method: 'sess_1:session.user_action.answer', request: { id: 'question', approved: true },
    });
    expect(nextSocket?.emitted[0]?.data).toMatchObject({
      method: 'sess_1:session.user_action.answer',
      authorization: { kind: 'session.write', sessionId: 'sess_1' },
    });
  });

  it('cancels the exact issued request when the caller aborts', async () => {
    const abort = new AbortController();
    let issued = () => {};
    const emitted = new Promise<void>((resolve) => { issued = resolve; });
    configureNextSocket = (socket) => { socket.ackMode = 'never'; socket.onEmit = issued; };
    const pending = callSessionRpc({
      token: 't', sessionId: 'sess_1', mode: 'plain', ctx: null,
      method: 'sess_1:execution.run.wait', request: { runId: 'run_1' },
      timeoutMs: null, signal: abort.signal,
    });
    const rejected = pending.catch((error: unknown) => error);
    await emitted;
    const requestId = nextSocket?.emitted[0]?.data.requestId;
    abort.abort();
    expect(await rejected).toMatchObject({ name: 'AbortError' });
    expect(nextSocket?.emitted).toContainEqual({ event: 'rpc-cancel', data: { requestId } });
  });

  it('closes the socket when connection fails before the RPC emit', async () => {
    configureNextSocket = (socket) => {
      socket.connectError = new Error('connect failed');
    };
    const promise = callSessionRpc({
      token: 't',
      sessionId: 'sess_1',
      mode: 'plain',
      method: 'sess_1:demo.method',
      request: { a: 1 },
      ctx: null,
    });

    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toMatchObject({ message: 'connect failed' });
    expect(readSessionRpcRequestDisposition(error)).toBe('notSent');
    expect(nextSocket?.disconnectCalls).toBe(1);
    expect(nextSocket?.closeCalls).toBe(1);
    expect(nextSocket?.listenerCount('connect')).toBe(0);
    expect(nextSocket?.listenerCount('connect_error')).toBe(0);
  });

  it('closes the socket when emit throws synchronously', async () => {
    configureNextSocket = (socket) => {
      socket.emitError = new Error('emit failed');
    };
    const promise = callSessionRpc({
      token: 't',
      sessionId: 'sess_1',
      mode: 'plain',
      method: 'sess_1:demo.method',
      request: { a: 1 },
      ctx: null,
    });

    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toMatchObject({ message: 'emit failed' });
    expect(readSessionRpcRequestDisposition(error)).toBe('outcomeUnknown');
    expect(nextSocket?.disconnectCalls).toBe(1);
    expect(nextSocket?.closeCalls).toBe(1);
  });

  it('closes the socket when the RPC ack times out', async () => {
    vi.useFakeTimers();
    configureNextSocket = (socket) => {
      socket.ackMode = 'never';
    };
    const promise = callSessionRpc({
      token: 't',
      sessionId: 'sess_1',
      mode: 'plain',
      method: 'sess_1:demo.method',
      request: { a: 1 },
      timeoutMs: 10,
      ctx: null,
    });
    const errorPromise = promise.catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(10);

    const error = await errorPromise;
    expect(error).toMatchObject({ message: 'RPC call timeout' });
    expect(readSessionRpcRequestDisposition(error)).toBe('outcomeUnknown');
    expect(readRpcErrorCode(error)).toBe(RPC_ERROR_CODES.OUTCOME_UNKNOWN);
    expect(nextSocket?.disconnectCalls).toBe(1);
    expect(nextSocket?.closeCalls).toBe(1);
  });

  it('lets caller-lifecycle RPCs wait without a competing local ack timeout', async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    configureNextSocket = (socket) => {
      socket.ackMode = 'never';
    };
    const promise = callSessionRpc({
      token: 't',
      sessionId: 'sess_1',
      mode: 'plain',
      method: 'sess_1:execution.run.wait',
      request: { runId: 'run_1' },
      timeoutMs: null,
      signal: abort.signal,
      ctx: null,
    });
    const errorPromise = promise.catch((caught: unknown) => caught);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(nextSocket?.disconnectCalls).toBe(0);
    expect(nextSocket?.emitted[0]?.data).toHaveProperty('timeoutMs', null);

    abort.abort();
    const error = await errorPromise;
    expect(error).toMatchObject({ name: 'AbortError' });
    expect(readSessionRpcRequestDisposition(error)).toBe('outcomeUnknown');
    expect(nextSocket?.disconnectCalls).toBe(1);
    expect(nextSocket?.closeCalls).toBe(1);
  });

  it('settles an emitted RPC as outcome-unknown when its socket disconnects before acknowledgement', async () => {
    let resolveEmitted = () => {};
    const emitted = new Promise<void>((resolve) => {
      resolveEmitted = resolve;
    });
    configureNextSocket = (socket) => {
      socket.ackMode = 'never';
      socket.onEmit = resolveEmitted;
    };
    const promise = callSessionRpc({
      token: 't',
      sessionId: 'sess_1',
      mode: 'plain',
      method: 'sess_1:execution.run.wait',
      request: { runId: 'run_1' },
      timeoutMs: null,
      ctx: null,
    });

    await emitted;
    nextSocket?.trigger('disconnect', 'transport close');
    const error = await promise.catch((caught: unknown) => caught);
    expect(error).toMatchObject({ message: 'RPC socket disconnected before acknowledgement' });
    expect(readSessionRpcRequestDisposition(error)).toBe('outcomeUnknown');
    expect(nextSocket?.disconnectCalls).toBe(1);
    expect(nextSocket?.closeCalls).toBe(1);
  });

  it('settles a connect-then-disconnect race before emission even with no acknowledgement timeout', async () => {
    configureNextSocket = (socket) => {
      socket.ackMode = 'never';
      socket.disconnectAfterConnect = true;
    };

    const promise = callSessionRpc({
      token: 't',
      sessionId: 'sess_1',
      mode: 'plain',
      method: 'sess_1:execution.run.wait',
      request: { runId: 'run_1' },
      timeoutMs: null,
      ctx: null,
    });

    const error = await promise.catch((caught: unknown) => caught);
    expect(readRpcErrorCode(error)).toBe(RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE);
    expect(readSessionRpcRequestDisposition(error)).toBe('notSent');
    expect(nextSocket?.emitted).toHaveLength(0);
    expect(nextSocket?.disconnectCalls).toBe(1);
    expect(nextSocket?.closeCalls).toBe(1);
  });
});
