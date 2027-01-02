import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { waitForIdleObservation, waitForSessionIdle, type IdleSocketObserver } from './waitForSessionIdle.js';
import type { SessionTurnActivity } from './sessionTurnActivity.js';

afterEach(() => {
  vi.useRealTimers();
});

it('cancels the Session lookup when the caller leaves on a host without AbortSignal.any', async () => {
  const nativeStatic = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  Reflect.deleteProperty(AbortSignal, 'any');
  onTestFinished(() => { if (nativeStatic) Object.defineProperty(AbortSignal, 'any', nativeStatic); });
  const caller = new AbortController();
  const waiting = waitForSessionIdle({ timeoutMs: 1000, signal: caller.signal,
    readTarget: ({ signal }) => new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  caller.abort();
  await expect(waiting).resolves.toEqual({ ok: false, code: 'cancelled' });
});

it.each([0, 1])('uses coherent activity when the Home still has a Follow note and %i foreground inputs', async (pendingInputCount) => {
  const turn = { pendingUserTurns: pendingInputCount, activeTaskInFlight: false,
    turnInFlight: pendingInputCount > 0, pendingInputCount };
  const waitForObservation = vi.fn(async () => ({ idle: true as const, observedAt: Date.now() }));
  await expect(waitForSessionIdle({
    timeoutMs: 1_000,
    readTarget: async () => ({
      ok: true, sessionId: 'receiver',
      projection: { latestTurnStatus: 'completed', pendingCount: pendingInputCount + 1, pendingDeliveringInputAt: null },
      readTurnActivity: async () => turn,
      waitForObservation,
    }),
  })).resolves.toMatchObject({ ok: true });
  expect(waitForObservation).toHaveBeenCalledWith(expect.objectContaining({ initialTurnActivity: turn }));
});

it.each([false, true])('handles additive parent completion while ignoring sidechain completion (%s)', async (parentCompleted) => {
  vi.useFakeTimers();
  const sessionId = 'session';
  const subscribed = Promise.withResolvers<Parameters<IdleSocketObserver>[0]>();
  const waiting = waitForIdleObservation({
    sessionId,
    timeoutMs: 1_000,
    initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: true, turnInFlight: true },
    initialAgentState: { requests: {} },
    observe: (handlers) => {
      subscribed.resolve(handlers);
      return { dispose: async () => {} };
    },
    readSnapshot: async () => null,
    openAgentState: JSON.parse,
    openMessage: (content) => content && typeof content === 'object' && 'v' in content ? content.v : null,
  });
  const result = waiting.catch((error: unknown) => error instanceof Error ? error.message : error);
  const socket = await subscribed.promise;
  await socket.onUpdate({
    id: 'legacy-child-complete', seq: 2, createdAt: 2,
    body: { t: 'new-message', sid: sessionId, delivery: 'full', message: {
      id: 'child-complete', seq: 2, localId: null, sidechainId: null, createdAt: 2, updatedAt: 2,
      content: { t: 'plain', v: {
        role: 'agent', content: { type: 'event', data: { type: 'task_complete' } }, meta: { sidechainId: 'legacy-child' },
      } },
    } },
  });
  if (parentCompleted) {
    await socket.onUpdate({
      id: 'parent-complete', seq: 3, createdAt: 3,
      body: { t: 'new-message', sid: sessionId, delivery: 'full', futureUpdateField: 1, message: {
        id: 'parent-complete', seq: 3, localId: null, sidechainId: null, createdAt: 3, updatedAt: 3,
        content: { t: 'plain', v: {
          role: 'agent', content: { type: 'event', data: { type: 'task_complete' } },
        } },
      } },
    });
  }
  await vi.advanceTimersByTimeAsync(1_000);

  if (parentCompleted) expect(await result).toMatchObject({ idle: true });
  else expect(await result).toBe('timeout');
});

it.each(['push', 'reconnect'] as const)('settles when a Session with Pending input has been removed (%s)', async (delivery) => {
  vi.useFakeTimers();
  const sessionId = 'waiting-session';
  const subscribed = Promise.withResolvers<Parameters<IdleSocketObserver>[0]>();
  const dispose = vi.fn(async () => {});
  let removed = false;
  const readSnapshot = async () => {
    if (removed) return 'session_not_found' as const;
    throw new Error('Home temporarily unreachable');
  };
  const result = waitForSessionIdle({
    timeoutMs: 1_000,
    readTarget: async () => ({
      ok: true, sessionId,
      projection: { latestTurnStatus: 'in_progress', pendingCount: 1 },
      readTurnActivity: async () => { throw new Error('Transcript unavailable'); },
      waitForObservation: options => waitForIdleObservation({
        ...options,
        initialAgentState: null, readSnapshot,
        observe: handlers => { subscribed.resolve(handlers); return { dispose }; },
        openAgentState: JSON.parse, openMessage: () => null,
      }),
    }),
  });
  const socket = await subscribed.promise;
  const deletion = (sid: string) => ({ id: 'delete', seq: 2, createdAt: 2, body: { t: 'delete-session', sid } });
  await socket.onUpdate(deletion('other-session'));
  await socket.onUpdate({ body: deletion(sessionId).body });
  socket.onConnected();
  await vi.advanceTimersByTimeAsync(0);
  expect(dispose).not.toHaveBeenCalled();

  if (delivery === 'push') await socket.onUpdate(deletion(sessionId));
  else { removed = true; socket.onConnected(); }
  await vi.advanceTimersByTimeAsync(0);
  expect(dispose).toHaveBeenCalledTimes(1);
  await expect(result).resolves.toEqual({ ok: false, code: 'session_not_found' });
});

it.each([0, 3])('keeps reconnect catch-up after turn completion with %i retained Follow notes', async (pendingCount) => {
  vi.useFakeTimers();
  const sessionId = 'session';
  const completed = { pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false, pendingInputCount: 0 };
  const activityRead = Promise.withResolvers<SessionTurnActivity>();
  const recheckTurnActivity = vi.fn(() => activityRead.promise);
  const readSnapshot = vi.fn(async () => ({
    projection: { latestTurnStatus: 'completed', pendingCount, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 },
    agentState: { requests: {} },
  }));
  const subscribed = Promise.withResolvers<Parameters<IdleSocketObserver>[0]>();
  const waiting = waitForIdleObservation({
    sessionId,
    timeoutMs: 1_000,
    initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: true, turnInFlight: true, pendingInputCount: 1 },
    initialAgentState: { requests: {} },
    preferProjectionUpdates: true,
    observe: (handlers) => {
      subscribed.resolve(handlers);
      return { dispose: async () => {} };
    },
    recheckTurnActivity,
    readSnapshot,
    openAgentState: JSON.parse,
    openMessage: (content) => content,
  });
  const result = waiting.catch((error: unknown) => error instanceof Error ? error.message : error);
  const transport = await subscribed.promise;

  // The terminal fact was committed while this requester was disconnected.
  transport.onConnected();
  await transport.onUpdate({
    id: 'metadata', seq: 7, createdAt: Date.now(),
    body: { t: 'update-session', id: sessionId, metadata: { value: '{}', version: 2 } },
  });
  activityRead.resolve(completed);
  await vi.advanceTimersByTimeAsync(1_000);

  expect(await result).toMatchObject({ idle: true });
  expect(recheckTurnActivity).toHaveBeenCalledTimes(1);
  expect(readSnapshot).toHaveBeenCalledTimes(1);
});

it.each([0, 1])('reconciles a terminal turn push with %i input still pending at Home', async (pendingInputCount) => {
  vi.useFakeTimers();
  const sessionId = 'waiting-session';
  const subscribed = Promise.withResolvers<Parameters<IdleSocketObserver>[0]>();
  const readTurnActivity = vi.fn(async () => ({
    pendingUserTurns: pendingInputCount,
    activeTaskInFlight: false,
    turnInFlight: pendingInputCount > 0,
    pendingInputCount,
  }));
  const waiting = waitForIdleObservation({
    sessionId,
    timeoutMs: 1_000,
    initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true, pendingInputCount: 1 },
    initialAgentState: { requests: {} },
    preferProjectionUpdates: true,
    observe: handlers => {
      subscribed.resolve(handlers);
      return { dispose: async () => {} };
    },
    readSnapshot: async () => null,
    recheckTurnActivity: readTurnActivity,
    openAgentState: JSON.parse,
    openMessage: (content) => content && typeof content === 'object' && 'v' in content ? content.v : null,
  }).catch((error: unknown) => error instanceof Error ? error.message : error);
  const socket = await subscribed.promise;
  const push = (seq: number, event: Record<string, unknown>) => socket.onUpdate({
    id: 'update-' + seq, seq, createdAt: seq, body: event,
  });

  // Pending input retires independently of the turn status projection.
  await push(1, { t: 'update-session', id: sessionId, latestTurnStatus: 'in_progress' });
  await push(2, { t: 'pending-changed', sid: sessionId, pendingVersion: 2, pendingCount: 0 });
  expect(readTurnActivity).not.toHaveBeenCalled();
  await push(3, { t: 'new-message', sid: sessionId, delivery: 'full', message: {
    id: 'ready', seq: 3, localId: null, sidechainId: null, createdAt: 3, updatedAt: 3,
    content: { t: 'plain', v: { role: 'agent', content: { type: 'event', data: { type: 'ready' } } } },
  } });
  await push(4, { t: 'update-session', id: sessionId, latestTurnStatus: 'completed' });
  await vi.advanceTimersByTimeAsync(1_000);

  expect(await waiting).toEqual(pendingInputCount === 0 ? expect.objectContaining({ idle: true }) : 'timeout');
  expect(readTurnActivity).toHaveBeenCalledTimes(1);
});

it.each([0, 1])('reconciles Home activity with %i input pending when ready follows the terminal push', async (pendingInputCount) => {
  vi.useFakeTimers();
  const sessionId = 'waiting-session';
  const subscribed = Promise.withResolvers<Parameters<IdleSocketObserver>[0]>();
  const terminalRead = Promise.withResolvers<SessionTurnActivity>();
  const readTurnActivity = vi.fn<() => Promise<SessionTurnActivity>>(async () => ({
    pendingUserTurns: pendingInputCount,
    activeTaskInFlight: false,
    turnInFlight: pendingInputCount > 0,
    pendingInputCount,
  })).mockImplementationOnce(() => terminalRead.promise);
  const waiting = waitForIdleObservation({
    sessionId,
    timeoutMs: 1_000,
    initialTurnActivity: { pendingUserTurns: 1, activeTaskInFlight: false, turnInFlight: true, pendingInputCount: 1 },
    initialAgentState: { requests: {} },
    preferProjectionUpdates: true,
    observe: handlers => {
      subscribed.resolve(handlers);
      return { dispose: async () => {} };
    },
    readSnapshot: async () => null,
    recheckTurnActivity: readTurnActivity,
    openAgentState: JSON.parse,
    openMessage: content => content && typeof content === 'object' && 'v' in content ? content.v : null,
  }).catch((error: unknown) => error instanceof Error ? error.message : error);
  const socket = await subscribed.promise;
  const push = (seq: number, body: Record<string, unknown>) => socket.onUpdate({
    id: 'update-' + seq, seq, createdAt: seq, body,
  });

  await push(1, { t: 'new-message', sid: sessionId, delivery: 'full', message: {
    id: 'input', seq: 1, localId: null, sidechainId: null, createdAt: 1, updatedAt: 1,
    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'answer me' } } },
  } });
  const ready = (seq: number) => push(seq, { t: 'new-message', sid: sessionId, delivery: 'full', message: {
    id: 'ready-' + seq, seq, localId: null, sidechainId: null, createdAt: seq, updatedAt: seq,
    content: { t: 'plain', v: { role: 'agent', content: { type: 'event', data: { type: 'ready' } } } },
  } });
  // An older queue observation follows the input row. The terminal read starts
  // with retained input, then the final ready invalidates it.
  await push(2, { t: 'pending-changed', sid: sessionId, pendingVersion: 2, pendingCount: 1 });
  await push(3, { t: 'update-session', id: sessionId, latestTurnStatus: 'in_progress' });
  await push(4, { t: 'update-session', id: sessionId, latestTurnStatus: 'completed' });
  expect(readTurnActivity).toHaveBeenCalledTimes(1);
  await ready(5);
  terminalRead.resolve({ pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false, pendingInputCount: 0 });
  await vi.advanceTimersByTimeAsync(1_000);

  expect(await waiting).toEqual(pendingInputCount === 0 ? expect.objectContaining({ idle: true }) : 'timeout');
  expect(readTurnActivity).toHaveBeenCalledTimes(2);
});
