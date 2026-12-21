import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import type { AxiosResponse } from 'axios';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';

const { createSocketIoConnection } = vi.hoisted(() => ({ createSocketIoConnection: vi.fn() }));

vi.mock('socket.io-client', async (importOriginal) => ({
  ...await importOriginal<typeof import('socket.io-client')>(),
  io: createSocketIoConnection,
}));

type SocketHandler = (value: unknown) => void;

function createSocketStub() {
  const handlers = new Map<string, Set<SocketHandler>>();
  const on = (event: string, handler: SocketHandler) => {
    const set = handlers.get(event) ?? new Set<SocketHandler>();
    set.add(handler);
    handlers.set(event, set);
  };
  const off = (event: string, handler: SocketHandler) => {
    const set = handlers.get(event);
    if (!set) return;
    set.delete(handler);
  };
  const emit = (event: string, value: unknown) => {
    const set = handlers.get(event);
    if (!set) return;
    for (const handler of [...set]) {
      handler(value);
    }
  };
  return {
    on,
    off,
    connect: () => undefined,
    disconnect: () => undefined,
    close: () => undefined,
    emit,
  };
}

describe('waitForIdleViaSocket', () => {
  it('rechecks the admitted input when its completed projection precedes native assistant delivery', async () => {
    vi.useFakeTimers();
    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');
    const { detectSessionTurnActivityFromProjection } = await import('@/session/query/detectSessionTurnInFlight');
    let current = { latestTurnStatus: 'in_progress', pendingCount: 0,
      pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 };
    const result = waitForIdleViaSocket({ token: 'token', sessionId: 'sess-1', ctx: null,
      sessionEncryptionMode: 'plain', timeoutMs: 120_000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      initialAgentStateCiphertextBase64: null, preferProjectionUpdates: false,
      readyCompletesPendingUserTurns: false,
      recheckTurnActivity: async () => {
        const activity = detectSessionTurnActivityFromProjection(current);
        if (!activity) throw new Error('Expected the current input projection');
        return activity;
      },
    });
    let settled = false;
    void result.then(() => { settled = true; }, () => {});
    await vi.advanceTimersByTimeAsync(0);
    // QA seq34 was committed before completion, which preceded seq37 by 66ms.
    // No task-start or assistant delivery was observed by this subscriber.
    const complete = (controlledByUser = false) => socket.emit('update', { id: 'completed', seq: 36, createdAt: 1794322921749, body: {
      t: 'update-session', id: 'sess-1', latestTurnStatus: 'completed', pendingCount: 0,
      pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
      agentState: { value: JSON.stringify({ controlledByUser, requests: {} }), version: 1 },
    } });
    // A previous turn's terminal projection cannot finish this admitted input.
    complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    current = { ...current, latestTurnStatus: 'completed' };
    complete(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    complete();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    await expect(result).resolves.toMatchObject({ idle: true });
  });

  it.each(['projection', 'transcript'] as const)('settles a queued input from the published failed turn when materialization delivery was missed (%s)', async (source) => {
    vi.useFakeTimers();
    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');
    const result = waitForIdleViaSocket({ token: 'token', sessionId: 'sess-1', ctx: null,
      sessionEncryptionMode: 'plain', timeoutMs: 1000, preferProjectionUpdates: true,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      initialAgentStateCiphertextBase64: null });
    let settled = false;
    void result.then(() => { settled = true; }, () => {});
    await vi.advanceTimersByTimeAsync(0);
    if (source === 'projection') socket.emit('update', { id: 'failed', seq: 2, createdAt: 2, body: {
      t: 'update-session', id: 'sess-1', latestTurnStatus: 'failed', pendingCount: 0,
      pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
    } });
    // Recorded OpenCode refusal: a native turn_failed followed by host ready.
    for (const [index, content] of [
      { type: 'acp', agentId: 'opencode', data: { type: 'turn_failed', id: 'native-turn-1' } },
      { type: 'event', data: { type: 'ready' } },
    ].entries()) if (source === 'transcript') socket.emit('update', { id: `terminal-${index}`, seq: index + 2, createdAt: 2, body: {
      t: 'new-message', delivery: 'full', sid: 'sess-1', message: {
        id: `terminal-${index}`, seq: index + 2, localId: null, createdAt: 2, updatedAt: 2,
        content: { t: 'plain', v: { role: 'agent', content } },
      },
    } });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    await expect(result).resolves.toMatchObject({ idle: true });
  });
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('keeps an active Codex turn busy across assistant checkpoints until its terminal lifecycle event', async () => {
    vi.useFakeTimers();
    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');
    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: true, turnInFlight: true },
      initialAgentStateCiphertextBase64: null,
    });
    let settled = false;
    void promise.then(() => { settled = true; }, () => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);

    const emitMessage = (seq: number, value: unknown) => socket.emit('update', {
      id: `u-${seq}`,
      seq,
      createdAt: seq,
      body: {
        t: 'new-message',
        delivery: 'full',
        sid: 'sess-1',
        message: {
          id: `m-${seq}`,
          seq,
          localId: null,
          createdAt: seq,
          updatedAt: seq,
          content: { t: 'plain', v: value },
        },
      },
    });
    for (const [index, segmentState] of ['streaming', 'complete'].entries()) {
      emitMessage(index + 1, {
        role: 'agent',
        content: {
          type: 'acp',
          provider: 'codex',
          data: { type: 'message', message: 'Checking the next file.' },
        },
        meta: {
          happierStreamSegmentV1: {
            v: 1,
            segmentKind: 'assistant',
            segmentLocalId: 'segment-1',
            segmentState,
            startedAtMs: 1,
            updatedAtMs: index + 1,
          },
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
    }

    emitMessage(3, {
      role: 'agent',
      content: { type: 'acp', provider: 'codex', data: { type: 'task_complete', id: 'task-1' } },
    });
    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true }));
  });

  it.each(['completed', null] as const)('retains queued input across an earlier ready with initial turn status %s', async (latestTurnStatus) => {
    vi.useFakeTimers();
    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    const { detectSessionTurnActivityFromProjection } = await import('@/session/query/detectSessionTurnInFlight');
    const initialTurnActivity = detectSessionTurnActivityFromProjection({
      latestTurnStatus, pendingCount: 2, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
    });
    if (!initialTurnActivity) throw new Error('Expected the durable queue projection to be busy');
    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');
    const result = waitForIdleViaSocket({
      token: 'token', sessionId: 'sess-1', ctx: null, sessionEncryptionMode: 'plain', timeoutMs: 1_000,
      initialTurnActivity, initialAgentStateSummary: { pendingRequestsCount: 0 }, initialAgentStateCiphertextBase64: null,
      preferProjectionUpdates: true,
    });
    let settled = false;
    void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    socket.emit('update', {
      id: 'partial-queue-retirement', seq: 1, createdAt: Date.now(),
      body: { t: 'pending-changed', sid: 'sess-1', pendingCount: 1, pendingVersion: 1 },
    });
    socket.emit('update', {
      id: 'previous-ready', seq: 2, createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full', sid: 'sess-1',
        message: {
          id: 'previous-ready', seq: 2, localId: null, createdAt: 2, updatedAt: 2,
          content: { t: 'plain', v: { role: 'agent', content: { type: 'event', data: { type: 'ready' } } } },
        },
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    const project = (status: 'in_progress' | 'completed', seq: number) => socket.emit('update', {
      id: `projection-${seq}`, seq, createdAt: Date.now(),
      body: {
        t: 'update-session', id: 'sess-1', latestTurnStatus: status, pendingCount: 0,
        pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
      },
    });
    project('in_progress', 3);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    project('completed', 4);
    await expect(result).resolves.toMatchObject({ idle: true });
  });

  it.each(['idle-confirmation', 'task-started'] as const)('does not let an older reconnect query erase a newer %s observation', async (kind) => {
    vi.useFakeTimers();
    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doUnmock('@/session/transport/http/sessionsHttp');
    const axios = (await import('axios')).default;
    const response = (data: unknown): AxiosResponse => ({
      status: 200, statusText: 'OK', headers: {}, config: { headers: new axios.AxiosHeaders() }, data,
    });
    let releaseOlderRead: (value: AxiosResponse) => void = () => undefined;
    let messages: unknown[] = [{
      id: 'start', seq: 1, localId: null, createdAt: 1, updatedAt: 1,
      content: { t: 'plain', v: {
        role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'task_started', id: 'task-1' } },
      } },
    }];
    const activity = {
      pendingCount: 0, pendingBlockedCount: 0, pendingBlockedNoEffectCount: 0,
      pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0, latestTurnStatus: null,
    };
    const httpRead = vi.spyOn(axios, 'get')
      .mockImplementationOnce(() => new Promise<AxiosResponse>((resolve) => { releaseOlderRead = resolve; }))
      .mockImplementation(async (url) => response(url.includes('/messages') ? { hasMore: false, messages, activity } : { session: createSessionRecordFixture({
        id: 'sess-1', encryptionMode: 'plain', metadata: '{}', agentState: JSON.stringify({ requests: {} }),
        latestTurnStatus: null, pendingCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
      }) }));
    const { detectSessionTurnActivity } = await import('@/session/query/detectSessionTurnInFlight');
    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');
    const activities: unknown[] = [];
    const result = waitForIdleViaSocket({
      token: 'token', sessionId: 'sess-1', ctx: null, sessionEncryptionMode: 'plain', timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false },
      initialAgentStateSummary: { pendingRequestsCount: 0 }, initialAgentStateCiphertextBase64: null,
      recheckTurnActivity: async () => {
        const activity = await detectSessionTurnActivity({
          token: 'token', sessionId: 'sess-1', encryptionMode: 'plain', encryptionKey: null, encryptionVariant: null,
        });
        activities.push(activity);
        return activity;
      },
    });
    let settled = false;
    void result.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    socket.emit('connect', undefined);
    if (kind === 'task-started') {
      socket.emit('update', {
        id: 'task-started', seq: 1, createdAt: Date.now(),
        body: { t: 'new-message', delivery: 'full', sid: 'sess-1', message: messages[0] },
      });
    }
    await vi.advanceTimersByTimeAsync(250);
    if (kind === 'idle-confirmation') {
      expect(activities).toContainEqual({ pendingUserTurns: 0, activeTaskInFlight: true, turnInFlight: true, pendingInputCount: 0 });
    }
    releaseOlderRead(response({ hasMore: false, messages: [], activity }));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);

    messages = [];
    socket.emit('update', {
      id: 'terminal', seq: 2, createdAt: Date.now(),
      body: {
        t: 'update-session', id: 'sess-1', latestTurnStatus: 'completed', pendingCount: 0,
        pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
      },
    });
    await expect(result).resolves.toMatchObject({ idle: true });
    httpRead.mockRestore();
  });

  it('cancels a busy idle observation and retires its deadline', async () => {
    vi.useFakeTimers();
    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');
    const controller = new AbortController();
    const result = waitForIdleViaSocket({
      token: 'token', sessionId: 'session-cancel', ctx: null, sessionEncryptionMode: 'plain', timeoutMs: 1000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: true, turnInFlight: true },
      initialAgentStateCiphertextBase64: JSON.stringify({ requests: { r1: { createdAt: 1 } } }),
      ...{ signal: controller.signal },
    });
    const observed = result.then((value) => value, (error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new Error('idle_observation_cancelled'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await observed).toMatchObject({ message: 'idle_observation_cancelled' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("observes one Session with an API token on that Session's socket, the only one Home admits for it", async () => {
    vi.useFakeTimers();
    vi.doUnmock('@/api/session/sockets');
    const { observeSessionSocketEvents } = await import('./sessionSocketAgentState');
    const socket = createApiSessionSocketStub();
    createSocketIoConnection.mockReturnValueOnce(socket);
    const token = `hap_v1_${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}_${'a'.repeat(43)}`;
    // Home admits an API token only as its exact Session's viewer (restrictedSocketAdmission), never Account-wide.
    const observation = observeSessionSocketEvents({ token, sessionId: 'session-a', scope: 'user',
      serverUrl: 'http://127.0.0.1:3210' }, { onError: vi.fn() });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(createSocketIoConnection).toHaveBeenCalledTimes(1);
      expect(createSocketIoConnection.mock.calls[0]?.[1]).toMatchObject({
        auth: { clientType: 'session-scoped', sessionId: 'session-a' } });
    } finally {
      await observation.dispose();
      createSocketIoConnection.mockReset();
    }
  });

  it('settles a Session observer when replacement socket construction fails', async () => {
    vi.useFakeTimers();
    vi.doUnmock('@/api/session/sockets');
    const { observeSessionSocketEvents } = await import('./sessionSocketAgentState');
    const socket = createApiSessionSocketStub();
    createSocketIoConnection.mockReturnValueOnce(socket);
    const onConnected = vi.fn();
    const onError = vi.fn();
    const observation = observeSessionSocketEvents(
      { token: 'token', sessionId: 'session', serverUrl: 'http://127.0.0.1:3210' },
      { onConnected, onError },
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(createSocketIoConnection).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
      expect(onConnected).toHaveBeenCalledTimes(1);

      createSocketIoConnection.mockImplementationOnce(() => {
        throw new Error('test replacement observation socket failed');
      });
      socket.connected = false;
      socket.trigger('disconnect', 'transport close');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(createSocketIoConnection).toHaveBeenCalledTimes(2);
      expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'action_failed', retryable: false }));
    } finally {
      await observation.dispose();
      createSocketIoConnection.mockReset();
    }
  });

  it('parks a busy wait and catches missed terminal evidence on socket reconnect', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    const busyAgentStateCiphertext = JSON.stringify({ controlledByUser: false, requests: { r1: { createdAt: 1 } } });
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    const recheckTurnActivity = vi.fn(async () => ({ pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: null,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      recheckTurnActivity,
      initialAgentStateCiphertextBase64: busyAgentStateCiphertext,
    });

    // A quiet busy wait makes no periodic reads; reconnect supplies catch-up evidence.
    await vi.advanceTimersByTimeAsync(500);
    expect(recheckTurnActivity).not.toHaveBeenCalled();
    socket.emit('connect', undefined);
    await vi.advanceTimersByTimeAsync(0);

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
  });

  it('does not resolve initially idle when the confirmation recheck fails', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: null,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const recheckTurnActivity = vi.fn(async () => {
      throw new Error('transcript unavailable');
    });
    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false },
      initialAgentStateSummary: { pendingRequestsCount: 0 },
      recheckTurnActivity,
      initialAgentStateCiphertextBase64: null,
    });
    const timeoutExpectation = expect(promise).rejects.toThrow('timeout');

    await vi.advanceTimersByTimeAsync(300);

    expect(recheckTurnActivity).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(1_000);
    await timeoutExpectation;
  });

  it('keeps waiting when a fresh recheck still reports busy agent state', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    const busyAgentStateCiphertext = JSON.stringify({ controlledByUser: false, requests: { r1: { createdAt: 1 } } });
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: busyAgentStateCiphertext,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      recheckTurnActivity: async () => ({ pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false }),
      initialAgentStateCiphertextBase64: busyAgentStateCiphertext,
    });

    const rejection = expect(promise).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(1_500);
    await rejection;
  });

  it('treats a completion event as idle when only a stale initial busy snapshot remains after reconnect', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: JSON.stringify({ controlledByUser: false, requests: { r1: { createdAt: 1 } } }),
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      recheckTurnActivity: async () => ({ pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false }),
      initialAgentStateCiphertextBase64: JSON.stringify({ controlledByUser: false, requests: { r1: { createdAt: 1 } } }),
    });

    socket.emit('update', {
      id: 'u_task_complete_stale_busy',
      seq: 1,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-1',
          seq: 1,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                type: 'acp',
                agentId: 'opencode',
                data: { type: 'task_complete', id: 'task-1' },
              },
            },
          },
        },
      },
    });

    await vi.advanceTimersByTimeAsync(1_500);

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
  });

  it('waits through pending-input materialization until the successor turn reaches a terminal projection', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({ agentState: null }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false },
      initialAgentStateSummary: { pendingRequestsCount: 0 },
      initialAgentStateCiphertextBase64: null,
      preferProjectionUpdates: true,
    });
    let settled = false;
    void promise.then(() => {
      settled = true;
    });

    socket.emit('update', {
      id: 'u_pending_input',
      seq: 1,
      createdAt: Date.now(),
      body: {
        t: 'pending-changed',
        sid: 'sess-1',
        sessionId: 'sess-1',
        pendingCount: 1,
        pendingVersion: 1,
      },
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(settled).toBe(false);

    socket.emit('update', {
      id: 'u_pending_materialized',
      seq: 2,
      createdAt: Date.now(),
      body: {
        t: 'pending-changed',
        sid: 'sess-1',
        sessionId: 'sess-1',
        pendingCount: 0,
        pendingVersion: 2,
      },
    });
    socket.emit('update', {
      id: 'u_successor_task_started',
      seq: 3,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-successor-task-started',
          seq: 3,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                type: 'acp',
                agentId: 'codex',
                data: { type: 'task_started', id: 'task-successor' },
              },
            },
          },
        },
      },
    });
    socket.emit('update', {
      id: 'u_successor_active',
      seq: 4,
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        id: 'sess-1',
        latestTurnStatus: 'in_progress',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      },
    });

    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(false);

    socket.emit('update', {
      id: 'u_successor_completed',
      seq: 5,
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        id: 'sess-1',
        latestTurnStatus: 'completed',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      },
    });

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
  });

  it('does not let a pending-input recheck resolve through delivery before the successor turn starts', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: null,
        latestTurnStatus: null,
        pendingCount: 0,
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      recheckTurnActivity: async () => ({ pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false }),
      initialAgentStateSummary: { pendingRequestsCount: 0 },
      initialAgentStateCiphertextBase64: null,
      preferProjectionUpdates: true,
    });
    let settled = false;
    void promise.then(() => {
      settled = true;
    });

    // The server clears queued pending count when the row is claimed for delivery; no successor
    // lifecycle projection exists yet. That is not idle evidence.
    socket.emit('update', {
      id: 'u_pending_claimed',
      seq: 1,
      createdAt: Date.now(),
      body: {
        t: 'pending-changed',
        sid: 'sess-1',
        sessionId: 'sess-1',
        pendingCount: 0,
        pendingVersion: 2,
      },
    });

    await vi.advanceTimersByTimeAsync(500);
    expect(settled).toBe(false);

    socket.emit('update', {
      id: 'u_successor_task_started_after_claim',
      seq: 2,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-successor-task-started-after-claim',
          seq: 2,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                type: 'acp',
                agentId: 'codex',
                data: { type: 'task_started', id: 'task-successor-after-claim' },
              },
            },
          },
        },
      },
    });
    socket.emit('update', {
      id: 'u_successor_active_after_claim',
      seq: 3,
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        id: 'sess-1',
        latestTurnStatus: 'in_progress',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      },
    });

    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(false);

    socket.emit('update', {
      id: 'u_successor_completed_after_claim',
      seq: 4,
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        id: 'sess-1',
        latestTurnStatus: 'completed',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      },
    });

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
  });

  it('does not let a bare ready event consume an unstarted pending user turn when disabled', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: null,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      initialAgentStateCiphertextBase64: JSON.stringify({ controlledByUser: false, requests: {} }),
      readyCompletesPendingUserTurns: false,
    });

    let settled = false;
    void promise.finally(() => {
      settled = true;
    });

    socket.emit('update', {
      id: 'u_stale_ready',
      seq: 1,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-stale-ready',
          seq: 1,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                id: 'ready_evt_before_turn_start',
                type: 'event',
                data: { type: 'ready' },
              },
            },
          },
        },
      },
    });

    await vi.advanceTimersByTimeAsync(200);
    expect(settled).toBe(false);

    socket.emit('update', {
      id: 'u_task_started',
      seq: 2,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-task-started',
          seq: 2,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                type: 'acp',
                agentId: 'codex',
                data: { type: 'task_started', id: 'task-1' },
              },
            },
          },
        },
      },
    });

    socket.emit('update', {
      id: 'u_task_complete',
      seq: 3,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-task-complete',
          seq: 3,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                type: 'acp',
                agentId: 'codex',
                data: { type: 'task_complete', id: 'task-1' },
              },
            },
          },
        },
      },
    });

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
  });

  it('uses terminal turn projection after stale ready once agent output is observed', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: null,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      initialAgentStateCiphertextBase64: JSON.stringify({ controlledByUser: false, requests: {} }),
      readyCompletesPendingUserTurns: false,
    });

    socket.emit('update', {
      id: 'u_stale_ready',
      seq: 1,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-stale-ready',
          seq: 1,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                id: 'ready_evt_before_agent_output',
                type: 'event',
                data: { type: 'ready' },
              },
            },
          },
        },
      },
    });
    socket.emit('update', {
      id: 'u_agent_message',
      seq: 2,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-agent-message',
          seq: 2,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                type: 'acp',
                agentId: 'codex',
                data: { type: 'message', message: 'done' },
              },
            },
          },
        },
      },
    });
    socket.emit('update', {
      id: 'u_terminal_projection',
      seq: 3,
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        id: 'sess-1',
        latestTurnStatus: 'completed',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      },
    });

    await vi.advanceTimersByTimeAsync(1_000);

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
  });

  it('allows ready to settle a pending user turn after agent output was observed when bare ready is disabled', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: null,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      initialAgentStateCiphertextBase64: JSON.stringify({ controlledByUser: false, requests: {} }),
      readyCompletesPendingUserTurns: false,
    });

    socket.emit('update', {
      id: 'u_agent_text',
      seq: 1,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-agent-text',
          seq: 1,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: { type: 'text', text: 'current answer' },
            },
          },
        },
      },
    });

    socket.emit('update', {
      id: 'u_ready_after_agent_text',
      seq: 2,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-ready-after-agent-text',
          seq: 2,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: {
            t: 'plain',
            v: {
              role: 'agent',
              content: {
                id: 'ready-after-agent-text',
                type: 'event',
                data: { type: 'ready' },
              },
            },
          },
        },
      },
    });

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
  });

  it('does not let projection-only completion resolve while transcript recheck is still busy', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    const recheckTurnActivity = vi.fn(async () => ({
      pendingUserTurns: 1,
      activeTaskInFlight: false,
      turnInFlight: true,
    }));
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: null,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: true, turnInFlight: true },
      recheckTurnActivity,
      initialAgentStateSummary: { pendingRequestsCount: 0 },
      initialAgentStateCiphertextBase64: null,
      preferProjectionUpdates: true,
      initialTurnActivityRequiresTranscriptIdleEvidence: true,
    });

    const rejection = expect(promise).rejects.toThrow('timeout');

    // Admit the managed transport before delivering the simulated server update.
    await vi.advanceTimersByTimeAsync(0);
    socket.emit('update', {
      id: 'u_completed_projection',
      seq: 1,
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        id: 'sess-1',
        latestTurnStatus: 'completed',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      },
    });

    await vi.advanceTimersByTimeAsync(1_500);

    await rejection;
    expect(recheckTurnActivity).toHaveBeenCalled();
  });

  it('resolves idle from update-session projection without message decrypt', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    const decrypt = vi.fn(() => null);
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/api/encryption', () => ({
      decodeBase64: vi.fn(() => new Uint8Array()),
      decrypt,
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: null,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: true, turnInFlight: true },
      initialAgentStateCiphertextBase64: null,
      preferProjectionUpdates: true,
    });

    socket.emit('update', {
      id: 'u_message_with_encrypted_content',
      seq: 1,
      createdAt: Date.now(),
      body: {
        t: 'new-message', delivery: 'full' as const,
        sid: 'sess-1',
        message: {
          id: 'msg-1',
          seq: 1,
          localId: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          content: { t: 'encrypted', c: 'ciphertext' },
        },
      },
    });
    socket.emit('update', {
      id: 'u_task_complete_projection',
      seq: 2,
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        id: 'sess-1',
        latestTurnStatus: 'completed',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      },
    });

    await vi.advanceTimersByTimeAsync(1_500);

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('resolves idle from terminal projection updates that omit pending counts', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    const decrypt = vi.fn(() => null);
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/api/encryption', () => ({
      decodeBase64: vi.fn(() => new Uint8Array()),
      decrypt,
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: null,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: true, turnInFlight: true },
      initialAgentStateSummary: { pendingRequestsCount: 0 },
      initialAgentStateCiphertextBase64: null,
      preferProjectionUpdates: true,
    });

    socket.emit('update', {
      id: 'u_terminal_projection',
      seq: 2,
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        id: 'sess-1',
        latestTurnStatus: 'completed',
        latestTurnStatusObservedAt: Date.now(),
      },
    });

    await vi.advanceTimersByTimeAsync(1_500);

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('does not report idle while the fresh AgentState says the Session is controlled by a local user', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    const controlledAgentState = JSON.stringify({ controlledByUser: true, requests: {} });
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: controlledAgentState,
        latestTurnStatus: 'completed',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false },
      recheckTurnActivity: async () => ({ pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false }),
      initialAgentStateSummary: { pendingRequestsCount: 0 },
      initialAgentStateCiphertextBase64: controlledAgentState,
      preferProjectionUpdates: true,
    });

    const rejection = expect(promise).rejects.toThrow('timeout');

    await vi.advanceTimersByTimeAsync(1_500);

    await rejection;
  });

  it('still reports idle from the projected pending-request count when no local user controls the Session', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    const uncontrolledAgentState = JSON.stringify({ controlledByUser: false, requests: {} });
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: uncontrolledAgentState,
        latestTurnStatus: 'completed',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false },
      recheckTurnActivity: async () => ({ pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false }),
      initialAgentStateSummary: { pendingRequestsCount: 0 },
      initialAgentStateCiphertextBase64: uncontrolledAgentState,
      preferProjectionUpdates: true,
    });

    await vi.advanceTimersByTimeAsync(1_500);

    await expect(promise).resolves.toEqual(expect.objectContaining({ idle: true, observedAt: expect.any(Number) }));
  });

  it('keeps a locally controlled Session busy when a projection update carries no AgentState', async () => {
    vi.useFakeTimers();

    const socket = createSocketStub();
    const controlledAgentState = JSON.stringify({ controlledByUser: true, requests: {} });
    vi.doMock('@/api/session/sockets', () => ({
     createSessionScopedSocket: () => socket,
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: false }) }),
    }));
    vi.doMock('@/session/transport/http/sessionsHttp', () => ({
      fetchSessionById: vi.fn().mockResolvedValue({
        agentState: controlledAgentState,
        latestTurnStatus: 'completed',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      }),
    }));

    const { waitForIdleViaSocket } = await import('./sessionSocketAgentState');

    const promise = waitForIdleViaSocket({
      token: 'token',
      sessionId: 'sess-1',
      ctx: { encryptionKey: new Uint8Array(32).fill(1), encryptionVariant: 'dataKey' },
      sessionEncryptionMode: 'plain',
      timeoutMs: 1_000,
      initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true },
      recheckTurnActivity: async () => ({ pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false }),
      initialAgentStateCiphertextBase64: controlledAgentState,
      preferProjectionUpdates: true,
    });

    const rejection = expect(promise).rejects.toThrow('timeout');

    socket.emit('update', {
      id: 'u_completed_projection_without_agent_state',
      seq: 1,
      createdAt: Date.now(),
      body: {
        t: 'update-session',
        id: 'sess-1',
        latestTurnStatus: 'completed',
        pendingPermissionRequestCount: 0,
        pendingUserActionRequestCount: 0,
      },
    });

    await vi.advanceTimersByTimeAsync(1_500);

    await rejection;
  });
});

describe('Run activity on openSessionEventSource', () => {
  afterEach(() => {
    vi.doUnmock('@/api/session/sockets');
    vi.resetModules();
  });

  it('wakes a Run watch only for the matching Session Run activity', async () => {
    const socket = createSocketStub();
    const connect = vi.fn(() => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: true }) }));
    vi.doMock('@/api/session/sockets', () => ({ createSessionScopedSocketConnection: connect }));
    const { openSessionEventSource } = await import('./sessionSocketAgentState');
    const source = openSessionEventSource({ token: 'token', sessionId: 'session-a',
      executionRun: { runId: 'run-a', sidechainId: 'sidechain-a' } });
    try {
      await vi.waitFor(() => expect(connect).toHaveBeenCalledOnce());
      const revision = source.currentRevision();
      const run = {
        runId: 'run-a', callId: 'call-a', sidechainId: 'sidechain-a', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
      };
      socket.emit('ephemeral', { type: 'execution-run-updated', machineId: 'machine-a', runId: run.runId });
      socket.emit('ephemeral', { type: 'execution-run-updated', sessionId: 'session-b', run });
      socket.emit('ephemeral', { type: 'execution-run-updated', sessionId: 'session-a', run: { ...run, runId: 'run-b' } });
      expect(source.currentRevision()).toBe(revision);
      socket.emit('ephemeral', { type: 'execution-run-updated', sessionId: 'session-a', run });
      expect(source.currentRevision()).toBe(revision + 1);
    } finally {
      await source.close();
    }
  });
});

describe('openSessionEventSource deadlines', () => {
  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('keeps a 30-day deadline pending across the Node timer boundary and expires at the full deadline', async () => {
    vi.useFakeTimers();
    const socket = createSocketStub();
    vi.doMock('@/api/session/sockets', () => ({
      createSessionScopedSocketConnection: () => ({ socket, transport: createSocketTransportAdapter({ ...socket, connected: true }) }),
    }));
    const { openSessionEventSource } = await import('./sessionSocketAgentState');
    const source = openSessionEventSource({ token: 'token', sessionId: 'sess-1' });
    const durationMs = 30 * 24 * 60 * 60 * 1_000;
    const deadlineMs = Date.now() + durationMs;
    const settled = vi.fn();
    const waiting = source.waitForChange(source.currentRevision(), { deadlineMs }).then((result) => {
      settled(result);
      return result;
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_147_483_647);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(deadlineMs - Date.now() - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(waiting).resolves.toBe(false);
    const controller = new AbortController();
    const nextDeadlineMs = Date.now() + durationMs;
    const cancelled = source.waitForChange(source.currentRevision(), { deadlineMs: nextDeadlineMs, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(2_147_483_647);
    controller.abort();
    await expect(cancelled).resolves.toBe(false);
    const changed = source.waitForChange(source.currentRevision(), { deadlineMs: nextDeadlineMs });
    socket.emit('ephemeral', { type: 'activity', id: 'sess-1', active: false, activeAt: Date.now() });
    await expect(changed).resolves.toBe(true);
    await source.close();
    expect(vi.getTimerCount()).toBe(0);
  });
});
