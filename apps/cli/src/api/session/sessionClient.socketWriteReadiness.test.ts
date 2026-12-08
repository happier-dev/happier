import { describe, expect, it, vi } from 'vitest';

import { createPlainSessionFixture } from '@/testkit/backends/sessionFixtures';
import {
  createApiSessionSocketStub,
  type ApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';

type Deferred = Readonly<{
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}>;

type MockConnectionState = Readonly<{
  phase: string;
  reason: string | null;
  attempt: number;
  nextRetryAt: number | null;
  lastConnectedAt: number | null;
  lastDisconnectedAt: number | null;
  lastErrorMessage: string | null;
}>;

function createDeferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const harness = vi.hoisted(() => ({
  sessionSocket: null as ApiSessionSocketStub | null,
  userSocket: null as ApiSessionSocketStub | null,
  startDeferred: null as Deferred | null,
}));

vi.mock('./sockets', () => ({
  createUserScopedSocket: () => {
    if (!harness.userSocket) throw new Error('Missing user socket stub');
    return harness.userSocket as any;
  },
}));

vi.mock('./connection/createSessionSocketTransport', () => ({
  createSessionSocketTransport: () => {
    if (!harness.sessionSocket) throw new Error('Missing session socket stub');
    return {
      socket: harness.sessionSocket as any,
      transport: {
        connect: async () => {},
        disconnect: async () => {},
        destroy: async () => {},
        isConnected: () => harness.sessionSocket?.connected === true,
        onConnected: () => () => {},
        onDisconnected: () => () => {},
        onError: () => () => {},
      },
    };
  },
}));

vi.mock('@happier-dev/connection-supervisor', () => ({
  DEFAULT_MANAGED_CONNECTION_POLICY: {},
  createManagedConnectionSupervisor: (params: {
    createTransport: () => unknown;
    onStateChange?: (state: { phase: string }) => void;
  }) => {
    let startPromise: Promise<void> | null = null;
    let state: MockConnectionState = {
      phase: 'idle',
      reason: null,
      attempt: 0,
      nextRetryAt: null,
      lastConnectedAt: null,
      lastDisconnectedAt: null,
      lastErrorMessage: null,
    };

    return {
      getState: () => state,
      reportProbeResult: vi.fn(),
      start: () => {
        if (!startPromise) {
          startPromise = (async () => {
            state = { ...state, phase: 'connecting' };
            params.onStateChange?.(state);
            params.createTransport();
            if (!harness.startDeferred) throw new Error('Missing start deferred');
            await harness.startDeferred.promise;
            if (harness.sessionSocket) {
              harness.sessionSocket.connected = true;
            }
            state = { ...state, phase: 'online', lastConnectedAt: Date.now() };
            params.onStateChange?.(state);
          })();
        }
        return startPromise;
      },
      stop: async () => {},
    };
  },
}));

describe('ApiSessionClient socket write readiness', () => {
  it('delays metadata updater execution until the managed session socket is online', async () => {
    harness.startDeferred = createDeferred();
    harness.sessionSocket = createApiSessionSocketStub({
      connected: false,
      emitWithAck: async (event, payload: any) => {
        if (event === 'update-metadata') {
          return { result: 'success', metadata: payload.metadata, version: payload.expectedVersion + 1 };
        }
        return { result: 'success' };
      },
    });
    harness.userSocket = createApiSessionSocketStub({ connected: true });

    const { ApiSessionClient } = await import('./sessionClient');
    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's-ready-metadata' }));
    const updater = vi.fn((metadata) => ({ ...metadata, startupReady: true }));

    const updatePromise = client.updateMetadata(updater);
    await Promise.resolve();
    await Promise.resolve();
    const updaterCallsBeforeOnline = updater.mock.calls.length;

    harness.startDeferred.resolve();
    await updatePromise;

    expect(updaterCallsBeforeOnline).toBe(0);
    expect(updater).toHaveBeenCalledTimes(1);
    expect(harness.sessionSocket.emitWithAck).toHaveBeenCalledWith('update-metadata', expect.any(Object));
  });

  it('delays agent-state updater execution until the managed session socket is online', async () => {
    harness.startDeferred = createDeferred();
    harness.sessionSocket = createApiSessionSocketStub({
      connected: false,
      emitWithAck: async (event, payload: any) => {
        if (event === 'update-state') {
          return { result: 'success', agentState: payload.agentState, version: payload.expectedVersion + 1 };
        }
        return { result: 'success' };
      },
    });
    harness.userSocket = createApiSessionSocketStub({ connected: true });

    const { ApiSessionClient } = await import('./sessionClient');
    const client = new ApiSessionClient('tok', createPlainSessionFixture({ id: 's-ready-state' }));
    const updater = vi.fn((agentState) => ({ ...agentState, startupReady: true }));

    const updatePromise = client.updateAgentState(updater);
    await Promise.resolve();
    await Promise.resolve();
    const updaterCallsBeforeOnline = updater.mock.calls.length;

    harness.startDeferred.resolve();
    await updatePromise;

    expect(updaterCallsBeforeOnline).toBe(0);
    expect(updater).toHaveBeenCalledTimes(1);
    expect(harness.sessionSocket.emitWithAck).toHaveBeenCalledWith('update-state', expect.any(Object));
  });

  describe('completed request history', () => {
    const decided = (completedAt: number, extra: Record<string, unknown> = {}) => ({
      tool: 'execute', kind: 'permission', arguments: { command: 'ls' },
      createdAt: completedAt - 1, completedAt, status: 'approved', decision: 'approved', ...extra,
    });

    async function startOnlineClient(id: string, agentState: unknown) {
      harness.startDeferred = createDeferred();
      harness.startDeferred.resolve();
      const sent: Array<Record<string, unknown>> = [];
      harness.sessionSocket = createApiSessionSocketStub({
        connected: false,
        emitWithAck: async (event, payload: any) => {
          if (event === 'update-state') {
            sent.push(JSON.parse(payload.agentState));
            return { result: 'success', agentState: payload.agentState, version: payload.expectedVersion + 1 };
          }
          return { result: 'success' };
        },
      });
      harness.userSocket = createApiSessionSocketStub({ connected: true });
      const { ApiSessionClient } = await import('./sessionClient');
      const client = new ApiSessionClient('tok', createPlainSessionFixture({
        id, agentState: agentState as never, agentStateVersion: 3,
      }));
      return { client, sent };
    }

    it('retires decisions an earlier runner settled on the first write after restart', async () => {
      const before = Date.now() - 60_000;
      const { client, sent } = await startOnlineClient('s-history-restart', {
        completedRequests: {
          oldPlain: decided(before),
          sessionGrant: decided(before, { decision: 'approved_for_session' }),
        },
      });

      await client.updateAgentState((state) => ({
        ...state,
        completedRequests: { ...state.completedRequests, fresh: decided(Date.now()) as never },
      }));

      expect(Object.keys((sent.at(-1)?.completedRequests ?? {}) as object).sort()).toEqual(['fresh', 'sessionGrant']);
    });

    it('retires a published decision once its tool call closes, without waiting for the turn to end', async () => {
      const { client, sent } = await startOnlineClient('s-history-tool-close', { completedRequests: {} });
      client.sendAgentMessage('agy', { type: 'task_started', id: 'turn-1' } as never);
      await client.updateAgentState((state) => ({
        ...state,
        completedRequests: { closedCall: decided(Date.now()) as never, liveCall: decided(Date.now()) as never },
      }));
      client.sendAgentMessage('agy', { type: 'tool-call', callId: 'closedCall', name: 'execute', input: {}, id: 'tc-1' } as never);
      client.sendAgentMessage('agy', { type: 'tool-result', callId: 'closedCall', output: { ok: true }, id: 'tr-1' } as never);
      client.sendAgentMessage('agy', { type: 'tool-call', callId: 'liveCall', name: 'execute', input: {}, id: 'tc-2' } as never);
      client.sendAgentMessage('agy', { type: 'tool-result', callId: 'liveCall', output: { _stream: true }, id: 'tr-2' } as never);

      await client.updateAgentState((state) => ({
        ...state,
        completedRequests: { ...state.completedRequests, next: decided(Date.now() + 1_000) as never },
      }));

      expect(Object.keys((sent.at(-1)?.completedRequests ?? {}) as object).sort()).toEqual(['liveCall', 'next']);
    });

    it('recovers a write over the relay packet budget by retiring every published plain decision', async () => {
      const { configuration } = await import('@/configuration');
      const budget = configuration.rpcResponseMaxBytes;
      const { client, sent } = await startOnlineClient('s-history-overflow', { completedRequests: {} });
      client.sendAgentMessage('agy', { type: 'task_started', id: 'turn-1' } as never);
      // One continuous turn: ~3,200 decisions of ~3.4 KB each, none of whose tool calls closed yet.
      const count = 3_184;
      const packetBytes = (state: unknown) => Buffer.byteLength(JSON.stringify({ agentState: JSON.stringify(state) }), 'utf8');
      const build = (commandBytes: number) => {
        const completedRequests: Record<string, unknown> = {
          sessionGrant: decided(Date.now(), { decision: 'approved_for_session' }),
        };
        for (let index = 0; index < count; index += 1) {
          completedRequests[`call-${index}`] = decided(Date.now(), { arguments: { command: `${index}:${'x'.repeat(commandBytes)}` } });
        }
        return completedRequests;
      };
      const perEntry = packetBytes({ completedRequests: build(0) });
      const history = build(Math.floor((budget - 20_000 - perEntry) / count));
      expect(packetBytes({ completedRequests: history })).toBeLessThan(budget);
      await client.updateAgentState((state) => ({ ...state, completedRequests: history as never }));
      const latest = decided(Date.now() + 1_000, { arguments: { command: 'y'.repeat(40_000) } });
      expect(packetBytes({ completedRequests: { ...history, latest } })).toBeGreaterThan(budget);

      await client.updateAgentState((state) => ({
        ...state,
        completedRequests: { ...state.completedRequests, latest: latest as never },
      }));

      expect(Object.keys((sent.at(-1)?.completedRequests ?? {}) as object).sort()).toEqual(['latest', 'sessionGrant']);
    });

    it('retires published decisions once their turn has ended and keeps later ones', async () => {
      const { client, sent } = await startOnlineClient('s-history-turn', { completedRequests: {} });
      await client.updateAgentState((state) => ({
        ...state,
        completedRequests: { finishedTurn: decided(Date.now()) as never },
      }));
      client.sendAgentMessage('agy', { type: 'task_started', id: 'turn-1' } as never);
      await client.updateAgentState((state) => state);
      expect(Object.keys((sent.at(-1)?.completedRequests ?? {}) as object)).toEqual(['finishedTurn']);

      client.sendAgentMessage('agy', { type: 'task_complete', id: 'turn-1' } as never);
      await vi.waitFor(async () => {
        await client.updateAgentState((state) => ({
          ...state,
          completedRequests: { ...state.completedRequests, nextTurn: decided(Date.now() + 1_000) as never },
        }));
        expect(Object.keys((sent.at(-1)?.completedRequests ?? {}) as object)).toEqual(['nextTurn']);
      });
    });
  });
});
