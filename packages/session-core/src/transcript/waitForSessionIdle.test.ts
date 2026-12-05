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

it('keeps waiting when a metadata-only sidechain completion arrives over the socket', async () => {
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
  await vi.advanceTimersByTimeAsync(1_000);

  expect(await result).toBe('timeout');
});

it('keeps reconnect catch-up when an unrelated Session metadata update follows turn completion', async () => {
  vi.useFakeTimers();
  const sessionId = 'session';
  const completed = { pendingUserTurns: 0, activeTaskInFlight: false, turnInFlight: false, pendingInputCount: 0 };
  const activityRead = Promise.withResolvers<SessionTurnActivity>();
  const recheckTurnActivity = vi.fn(() => activityRead.promise);
  const readSnapshot = vi.fn(async () => ({
    projection: { latestTurnStatus: 'completed', pendingCount: 0, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0 },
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
