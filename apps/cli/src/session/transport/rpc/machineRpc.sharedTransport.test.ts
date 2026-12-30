import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { REVIEW_START_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createSocketIoManagerStub } from '@/testkit/backends/apiSessionSocketHarness';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { observeActionExecutionThroughRuntimeRegistry } from '@/plugins/runtime/hooks/execution/dispatchExecutionInterceptionHooks';
import type { ResolvedPluginHookHandler } from '@/plugins/runtime/types';

const ioCalls = vi.hoisted(() => [] as unknown[]);
const createdSockets = vi.hoisted(() => [] as Array<ReturnType<typeof createMockSocket>>);
let nextConnectError: Error | null = null;
let stallNextHandshake = false;
let directoryPreflightReply: unknown;
let closeCount = 0;
let emitCalls: Array<{ event: string; payload: unknown }> = [];

function createMockSocket() {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const socket = {
    io: createSocketIoManagerStub(),
    connected: false,
    connect: vi.fn(() => {
      if (stallNextHandshake) {
        stallNextHandshake = false;
        return;
      }
      if (nextConnectError) {
        const err = nextConnectError;
        nextConnectError = null;
        socket.connected = false;
        for (const listener of listeners.get('connect_error') ?? []) listener(err);
        return;
      }
      socket.connected = true;
      for (const listener of listeners.get('connect') ?? []) listener();
    }),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      const set = listeners.get(event) ?? new Set<(...args: unknown[]) => void>();
      set.add(handler);
      listeners.set(event, set);
    }),
    off: vi.fn((event: string, handler?: (...args: unknown[]) => void) => {
      const set = listeners.get(event);
      if (handler) set?.delete(handler); else set?.clear();
    }),
    removeAllListeners: vi.fn(() => { listeners.clear(); }),
    disconnect: vi.fn(() => { socket.connected = false; }),
    close: vi.fn(() => { socket.connected = false; closeCount++; }),
    emit: vi.fn(),
    emitServerEvent: (event: string, ...args: unknown[]) => {
      if (event === 'disconnect') socket.connected = false;
      for (const listener of [...(listeners.get(event) ?? [])]) listener(...args);
    },
    emitWithAck: vi.fn(async (event: string, payload: unknown) => {
      emitCalls.push({ event, payload });
      if (directoryPreflightReply && payload && typeof payload === 'object' && 'method' in payload
        && payload.method === `machine-1:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`) {
        return { ok: true, result: directoryPreflightReply };
      }
      return { ok: true, result: { echoed: payload } };
    }),
  };
  return socket;
}

vi.mock('socket.io-client', () => ({
  io: vi.fn((...args: unknown[]) => {
    ioCalls.push(args);
    const sock = createMockSocket();
    createdSockets.push(sock);
    return sock;
  }),
}));

import { callExactMachineRpc, callMachineRpc, readMachineRpcRequestDisposition, withSharedMachineRpcTransport } from './machineRpc';
import { acquireSharedUserScopedSocket, withSharedUserScopedSocket, withUserScopedRpcSocket } from './withUserScopedRpcSocket';
import { observeAccountChanges } from '@/api/observeAccountChanges';
import { observeSessionSocketEvents } from '@/session/transport/socket/sessionSocketAgentState';

const originalAdapter = axios.defaults.adapter;
const homeGet = vi.fn<(url: string) => Promise<{ status: number; data: unknown }>>();

beforeEach(() => {
  homeGet.mockImplementation(async url => { throw new Error(`Unexpected GET ${url}`); });
  axios.defaults.adapter = async config => {
    const url = axios.getUri(config);
    if (config.method !== 'get') throw new Error(`Unexpected ${config.method} ${url}`);
    const reply = await homeGet(url);
    return { ...reply, statusText: 'OK', headers: {}, config };
  };
});

afterEach(() => {
  ioCalls.length = 0;
  createdSockets.length = 0;
  nextConnectError = null;
  stallNextHandshake = false;
  directoryPreflightReply = undefined;
  vi.unstubAllEnvs();
  closeCount = 0;
  emitCalls = [];
  homeGet.mockReset();
  axios.defaults.adapter = originalAdapter;
});

function installPlainMachineMock() {
  homeGet.mockImplementation(async url => {
    if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (url.endsWith('/v1/machines/machine-1')) {
      return {
        status: 200,
        data: {
          machine: {
            id: 'machine-1',
            kind: 'persistent',
            revokedAt: null,
            replacedByMachineId: null,
            storageMode: 'plain',
            dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          },
        },
      };
    }
    throw new Error(`Unexpected GET ${url}`);
  });
}

describe('Workflow Session directory preflight', () => {
  it('waits for the Home after an unsent directory preflight handshake times out', async () => {
    const { createCliActionDeps } = await import('@/session/actions/createCliActionDeps');
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'workflow-owner' })).toString('base64url')}.sig`;
    installPlainMachineMock();
    vi.stubEnv('HAPPIER_SESSION_SOCKET_CONNECT_TIMEOUT_MS', '25');
    stallNextHandshake = true;
    directoryPreflightReply = {
      ok: true,
      directory: '/workflow-project',
      directoryKind: 'path',
      directoryCreationRequired: false,
      checkout: null,
    };
    const actionDeps = createCliActionDeps({
      credentials: { token, encryption: null },
      token,
      sessionId: 'cli',
      serverId: 'home',
      serverHttpBaseUrl: 'https://home.test',
      mode: 'plain',
      ctx: null,
    });
    const input = SessionSpawnNewInputV2Schema.parse({
      creationKey: 'workflow-home-reconnect',
      executionTarget: { serverId: 'home', machineId: 'machine-1' },
      directory: { kind: 'path', path: '/workflow-project' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    });

    const result = await actionDeps.sessionSpawnNewDirectoryApprovalPreflight!({
      input,
      context: {
        surface: 'cli',
        authority: 'account_automation',
        admittedWorkflowStepStart: SESSION_SPAWN_NEW_ACTION_ID_V1,
      },
      signal: new AbortController().signal,
    });

    expect(result, result.type === 'error' ? JSON.stringify(result.result) : undefined)
      .toMatchObject({ type: 'not_required', preparedTarget: { directory: '/workflow-project' } });
    expect(createdSockets).toHaveLength(2);
    expect(createdSockets[0]?.emitWithAck).not.toHaveBeenCalled();
    expect(emitCalls).toEqual([{
      event: SOCKET_RPC_EVENTS.CALL,
      payload: expect.objectContaining({ method: `machine-1:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}` }),
    }]);
  });
});

describe('withSharedMachineRpcTransport', () => {
  it('shares one connection per authority for an Action After hook and opens the current Machine for each call', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1 })).toString('base64url')}.sig`;
    installPlainMachineMock();
    const hookId = 'action.execute.after';
    const pluginId = 'observer.plugin';
    const manifestPath = '/plugins/observer.plugin/plugin.json';
    const daemonEntryPath = '/plugins/observer.plugin/daemon.mjs';
    const declarationMethod = RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ;
    const executeMethod = RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE;
    const observer: ResolvedPluginHookHandler = {
      pluginId, hookId, priority: 0, registrationIndex: 0, manifestPath, daemonEntryPath,
      registration: {
        provenance: 'external',
        source: { kind: 'path' },
        sourceSpec: { kind: 'path', locator: '/plugins/observer.plugin', trustPolicy: 'local_trusted', installPolicy: 'link' },
        pluginId, manifestPath, daemonEntryPath,
        definition: { id: hookId, category: 'lifecycle', scope: 'tool', executionKind: 'observe', priority: 0 },
      },
      async handler() {
        const target = {
          credentials: { token, encryption: null },
          machineId: 'machine-1',
          serverUrl: 'https://home.test',
          requireCurrentMachine: true,
          timeoutMs: null,
        } as const;
        for (const resource of ['resolve', 'reobserve']) {
          await callExactMachineRpc({ ...target, method: declarationMethod, request: { resource } });
          await callExactMachineRpc({
            ...target, method: executeMethod, request: { resource }, authorityCeiling: 'account_automation',
          });
        }
      },
    };

    await observeActionExecutionThroughRuntimeRegistry({
      runtimeRegistry: { hookHandlersByHookId: new Map([[hookId, [observer]]]) },
      payload: {
        actionId: REVIEW_START_ACTION_ID_V1,
        input: {},
        invocation: { surface: 'ui', caller: { kind: 'host' } },
        outcome: { status: 'succeeded' },
        timestampMs: 1,
      },
    });

    expect(homeGet.mock.calls.filter(([url]) => url.endsWith('/v1/machines/machine-1'))).toHaveLength(4);
    expect(ioCalls).toHaveLength(2);
    expect(createdSockets.map(socket => socket.emitWithAck.mock.calls)).toEqual(
      [declarationMethod, executeMethod].map(method => [
        [SOCKET_RPC_EVENTS.CALL, expect.objectContaining({ method: `machine-1:${method}` })],
        [SOCKET_RPC_EVENTS.CALL, expect.objectContaining({ method: `machine-1:${method}` })],
      ]),
    );
    expect(createdSockets.every(socket => socket.close.mock.calls.length > 0)).toBe(true);
  });

  it('reuses a single socket connection and machine codec across sequential RPCs to the same machine and closes on exit', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1 })).toString('base64url')}.sig`;
    installPlainMachineMock();

    await withSharedMachineRpcTransport(async () => {
      const first = await callMachineRpc({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        method: 'actionOperation.get.v2',
        request: { operationId: 'op-1' },
        serverUrl: 'https://home.test',
      });
      const second = await callMachineRpc({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        method: 'daemon.terminal.stream.readBytes',
        request: { terminalId: 'term-1', byteOffset: 0 },
        serverUrl: 'https://home.test',
      });
      expect(first).toMatchObject({ echoed: expect.objectContaining({ method: 'machine-1:actionOperation.get.v2' }) });
      expect(second).toMatchObject({ echoed: expect.objectContaining({ method: 'machine-1:daemon.terminal.stream.readBytes' }) });
    });

    // Only one Socket.IO connection and one machine metadata resolution across both RPCs.
    expect(ioCalls).toHaveLength(1);
    expect(homeGet.mock.calls.filter(([url]) => url.endsWith('/v1/machines/machine-1'))).toHaveLength(1);
    expect(emitCalls.map(call => call.event)).toEqual([SOCKET_RPC_EVENTS.CALL, SOCKET_RPC_EVENTS.CALL]);
    expect(closeCount).toBeGreaterThanOrEqual(1);

    // After exiting withSharedMachineRpcTransport, a subsequent call opens a fresh socket.
    await callMachineRpc({
      credentials: { token, encryption: null },
      machineId: 'machine-1',
      method: 'daemon.terminal.stream.readBytes',
      request: { terminalId: 'term-1', byteOffset: 10 },
      serverUrl: 'https://home.test',
    });
    expect(ioCalls).toHaveLength(2);
    expect(homeGet.mock.calls.filter(([url]) => url.endsWith('/v1/machines/machine-1'))).toHaveLength(2);
  });

  it('isolates pooled sockets across different runWithServerHttpBaseUrl contexts when serverUrl is omitted', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1 })).toString('base64url')}.sig`;
    installPlainMachineMock();

    await withSharedMachineRpcTransport(async () => {
      await runWithServerHttpBaseUrl('https://home-a.test', () => callMachineRpc({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        method: 'actionOperation.get.v2',
        request: { operationId: 'op-a' },
      }));
      await runWithServerHttpBaseUrl('https://home-b.test', () => callMachineRpc({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        method: 'actionOperation.get.v2',
        request: { operationId: 'op-b' },
      }));
    });

    // Each server context must open its own socket and resolve its own machine metadata.
    expect(ioCalls).toEqual([
      ['https://home-a.test/', expect.any(Object)],
      ['https://home-b.test/', expect.any(Object)],
    ]);
    expect(homeGet.mock.calls.map(([url]) => url)).toContain('https://home-a.test/v1/machines/machine-1');
    expect(homeGet.mock.calls.map(([url]) => url)).toContain('https://home-b.test/v1/machines/machine-1');
  });

  it('evicts failed connect entries, translates Home connect RpcError with notSent disposition, and recovers on subsequent calls', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1 })).toString('base64url')}.sig`;
    installPlainMachineMock();
    nextConnectError = Object.assign(new Error('connect rejected'), {
      data: { error: 'permission_denied', statusCode: 403 },
    });

    await withSharedMachineRpcTransport(async () => {
      let caught: unknown;
      try {
        await callMachineRpc({
          credentials: { token, encryption: null },
          machineId: 'machine-1',
          method: 'actionOperation.get.v2',
          request: { operationId: 'op-1' },
          serverUrl: 'https://home.test',
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(RpcError);
      expect((caught as RpcError).rpcErrorCode).toBe('permission_denied');
      expect(readMachineRpcRequestDisposition(caught)).toBe('notSent');

      // Failed entry must have been evicted so the next call opens a fresh socket and succeeds.
      const recovered = await callMachineRpc({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        method: 'actionOperation.get.v2',
        request: { operationId: 'op-2' },
        serverUrl: 'https://home.test',
      });
      expect(recovered).toMatchObject({ echoed: expect.objectContaining({ method: 'machine-1:actionOperation.get.v2' }) });
    });

    expect(ioCalls).toHaveLength(2);
  });

  it('evicts and replaces a pooled socket that became disconnected before reuse', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1 })).toString('base64url')}.sig`;
    installPlainMachineMock();

    await withSharedMachineRpcTransport(async () => {
      await callMachineRpc({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        method: 'actionOperation.get.v2',
        request: { operationId: 'op-1' },
        serverUrl: 'https://home.test',
      });
      expect(createdSockets).toHaveLength(1);
      // Simulate the pooled socket dropping between sequential RPCs.
      createdSockets[0]!.connected = false;

      await callMachineRpc({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        method: 'daemon.terminal.stream.readBytes',
        request: { terminalId: 'term-1', byteOffset: 0 },
        serverUrl: 'https://home.test',
      });
    });

    expect(ioCalls).toHaveLength(2);
    expect(createdSockets[0]!.close).toHaveBeenCalled();
  });

  it('shares ONE user-scoped Socket.IO connection across observeAccountChanges and requireCurrentMachine RPC on same (serverUrl, token), and NEVER shares across different tokens or servers', async () => {
    const tokenA = `header.${Buffer.from(JSON.stringify({ sub: 'account-a', tokenEpoch: 1 })).toString('base64url')}.sig`;
    const tokenB = `header.${Buffer.from(JSON.stringify({ sub: 'account-b', tokenEpoch: 1 })).toString('base64url')}.sig`;
    installPlainMachineMock();

    const changes: unknown[] = [];
    const errors: unknown[] = [];

    await withSharedMachineRpcTransport(async () => {
      const sub = observeAccountChanges(
        { token: tokenA, serverUrl: 'https://home.test', entityId: 'artifact-1' },
        { onChange: change => changes.push(change ?? 'connected'), onError: err => errors.push(err) },
      );

      // Same (serverUrl, tokenA) + requireCurrentMachine: true (exact approval.request.decide path)
      // MUST reuse the exact same user-scoped Socket.IO connection (2 WS -> 1 WS).
      const replay = await callExactMachineRpc({
        credentials: { token: tokenA, encryption: null },
        serverUrl: 'https://home.test',
        machineId: 'machine-1',
        method: 'daemon.approval.request.replayApproved.v1',
        request: { artifactId: 'artifact-1' },
        requireCurrentMachine: true,
        timeoutMs: null,
      });
      expect(replay).toMatchObject({ echoed: expect.objectContaining({ method: 'machine-1:daemon.approval.request.replayApproved.v1' }) });
      expect(ioCalls).toHaveLength(1);

      // Disposing observer removes only its listeners and does not tear down the shared socket before scope exit.
      await sub.dispose();
      expect(createdSockets[0]!.close).not.toHaveBeenCalled();

      // Different token MUST open a distinct socket.
      await callExactMachineRpc({
        credentials: { token: tokenB, encryption: null },
        serverUrl: 'https://home.test',
        machineId: 'machine-1',
        method: 'daemon.approval.request.replayApproved.v1',
        request: { artifactId: 'artifact-1' },
        requireCurrentMachine: true,
        timeoutMs: null,
      });
      expect(ioCalls).toHaveLength(2);

      // Different serverUrl MUST open a distinct socket.
      await callExactMachineRpc({
        credentials: { token: tokenA, encryption: null },
        serverUrl: 'https://other-home.test',
        machineId: 'machine-1',
        method: 'daemon.approval.request.replayApproved.v1',
        request: { artifactId: 'artifact-1' },
        requireCurrentMachine: true,
        timeoutMs: null,
      });
      expect(ioCalls).toHaveLength(3);
    });

    expect(errors).toEqual([]);
    // Deterministic cleanup in finally closes every pooled socket.
    expect(createdSockets.every(sock => sock.close.mock.calls.length > 0)).toBe(true);
  });

  it('never acquires or connects a shared socket when the caller signal is already aborted', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1 })).toString('base64url')}.sig`;
    installPlainMachineMock();
    const aborted = new AbortController();
    aborted.abort(new Error('already_aborted'));

    await withSharedMachineRpcTransport(async () => {
      await expect(withUserScopedRpcSocket({
        token,
        serverUrl: 'https://home.test',
        connectTimeoutMs: 5_000,
        signal: aborted.signal,
      }, async () => 'unexpected')).rejects.toThrow('already_aborted');

      await expect(callMachineRpc({
        credentials: { token, encryption: null },
        machineId: 'machine-1',
        method: 'actionOperation.get.v2',
        request: { operationId: 'op-aborted' },
        serverUrl: 'https://home.test',
        signal: aborted.signal,
      })).rejects.toThrow('already_aborted');
    });

    expect(ioCalls).toHaveLength(0);
    expect(createdSockets).toHaveLength(0);
  });

  it('closes the shared socket pool in finally so post-settlement detached callers receive null and leak 0 sockets', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1 })).toString('base64url')}.sig`;
    let releaseDetached!: () => void;
    let detachedPromise!: Promise<void>;
    let detachedResult: ReturnType<typeof acquireSharedUserScopedSocket> | 'unset' = 'unset';

    await withSharedUserScopedSocket(async () => {
      const gate = new Promise<void>(resolve => { releaseDetached = resolve; });
      detachedPromise = gate.then(() => {
        detachedResult = acquireSharedUserScopedSocket({ token, serverUrl: 'https://home.test' });
      });
    });

    releaseDetached();
    await detachedPromise;
    expect(detachedResult).toBeNull();
    expect(ioCalls).toHaveLength(0);
    expect(createdSockets).toHaveLength(0);
  });

  it('falls back to supervised reconnection on transient disconnect or transient initial connect error during shared observeSessionSocketEvents', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1 })).toString('base64url')}.sig`;
    const connectedEvents: number[] = [];
    const updates: unknown[] = [];
    const errors: unknown[] = [];

    await withSharedMachineRpcTransport(async () => {
      const observer = observeSessionSocketEvents(
        { token, serverUrl: 'https://home.test', scope: 'user' },
        {
          onConnected: () => connectedEvents.push(createdSockets.length),
          onUpdate: (value) => updates.push(value),
          onError: (err) => errors.push(err),
        },
      );
      try {
        await vi.waitFor(() => {
          expect(createdSockets).toHaveLength(1);
          expect(connectedEvents.length).toBeGreaterThanOrEqual(1);
        });

        // Simulate a mid-wait transient disconnect on the shared socket.
        createdSockets[0]!.emitServerEvent('disconnect', 'transport close');

        // Must hand off to supervised reconnection (creating socket #2), fire onConnected, and deliver updates.
        await vi.waitFor(() => {
          expect(createdSockets.length).toBeGreaterThanOrEqual(2);
          expect(connectedEvents.length).toBeGreaterThanOrEqual(2);
        });
        createdSockets[1]!.emitServerEvent('update', { id: 'u1', seq: 1, createdAt: 1, body: { t: 'update-artifact', id: 'art-1' } });
        expect(updates).toHaveLength(1);
        expect(errors).toEqual([]);
      } finally {
        await observer.dispose();
      }
    });

    // Also verify transient initial connect failure falls back to supervised reconnection instead of failing immediately.
    ioCalls.length = 0;
    createdSockets.length = 0;
    connectedEvents.length = 0;
    updates.length = 0;
    errors.length = 0;
    nextConnectError = new Error('ECONNRESET');

    await withSharedMachineRpcTransport(async () => {
      const observer = observeSessionSocketEvents(
        { token, serverUrl: 'https://home.test', scope: 'user' },
        {
          onConnected: () => connectedEvents.push(createdSockets.length),
          onUpdate: (value) => updates.push(value),
          onError: (err) => errors.push(err),
        },
      );
      try {
        await vi.waitFor(() => {
          expect(createdSockets.length).toBeGreaterThanOrEqual(2);
          expect(connectedEvents.length).toBeGreaterThanOrEqual(1);
        });
        expect(errors).toEqual([]);
      } finally {
        await observer.dispose();
      }
    });
  });
});
