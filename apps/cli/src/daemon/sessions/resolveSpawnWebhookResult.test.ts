import { describe, expect, it, vi } from 'vitest';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionResult } from '@/rpc/handlers/registerSessionHandlers';
import type { TrackedSession } from '@/daemon/types';
import { resolveSpawnWebhookResult } from './resolveSpawnWebhookResult';

describe('resolveSpawnWebhookResult', () => {
  it('returns success results unchanged', () => {
    const pidToTrackedSession = new Map<number, TrackedSession>();
    const warn = vi.fn();
    const result: SpawnSessionResult = { type: 'success', sessionId: 'session-1' };

    const resolved = resolveSpawnWebhookResult({
      pid: 123,
      result,
      pidToTrackedSession,
      warn,
    });

    expect(resolved).toEqual(result);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['Requested title', 'A different title', undefined])('confirms the requested title only when the exact runner reports it (%s)', (reportedTitle) => {
    const trackedSession = {
      startedBy: 'daemon', pid: 123, happySessionId: 'session-1',
      ...(reportedTitle ? { happySessionMetadataFromLocalWebhook: { summary: { text: reportedTitle, updatedAt: 8 } } } : {}),
    } as TrackedSession;
    const result = { type: 'success', sessionId: 'session-1' } as const;
    const request = {
      pid: 123,
      result,
      pidToTrackedSession: new Map([[123, trackedSession]]),
      warn: vi.fn(),
      requestedInitialTitle: 'Requested title',
    };

    expect(resolveSpawnWebhookResult(request)).toEqual({
      ...result, ...(reportedTitle === request.requestedInitialTitle ? { initialTitleAccepted: true } : {}),
    });
  });

  it('converts webhook-timeout errors to success when tracked session already has a canonical session id', () => {
    const trackedSession = {
      startedBy: 'daemon',
      pid: 321,
      happySessionId: 'session-321',
    } as TrackedSession;
    const pidToTrackedSession = new Map<number, TrackedSession>([[321, trackedSession]]);
    const warn = vi.fn();

    const resolved = resolveSpawnWebhookResult({
      pid: 321,
      result: {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
        errorMessage: 'timed out',
      },
      pidToTrackedSession,
      warn,
    });

    expect(resolved).toEqual({ type: 'success', sessionId: 'session-321' });
    expect(pidToTrackedSession.get(321)?.happySessionId).toBe('session-321');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps attach webhook-timeout errors when the canonical session id came from the existing-session request', () => {
    const trackedSession = {
      startedBy: 'daemon',
      pid: 322,
      happySessionId: 'session-322',
      spawnOptions: {
        existingSessionId: 'session-322',
      },
    } as TrackedSession;
    const pidToTrackedSession = new Map<number, TrackedSession>([[322, trackedSession]]);
    const warn = vi.fn();
    const result: SpawnSessionResult = {
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      errorMessage: 'timed out',
    };

    const resolved = resolveSpawnWebhookResult({
      pid: 322,
      result,
      pidToTrackedSession,
      warn,
    });

    expect(resolved).toEqual(result);
    expect(pidToTrackedSession.get(322)?.happySessionId).toBe('session-322');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps webhook-timeout error when tracked session has no canonical session id yet', () => {
    const trackedSession = {
      startedBy: 'daemon',
      pid: 404,
      happySessionId: 'PID-404',
    } as TrackedSession;
    const pidToTrackedSession = new Map<number, TrackedSession>([[404, trackedSession]]);
    const warn = vi.fn();
    const result: SpawnSessionResult = {
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      errorMessage: 'timed out',
    };

    const resolved = resolveSpawnWebhookResult({
      pid: 404,
      result,
      pidToTrackedSession,
      warn,
    });

    expect(resolved).toEqual(result);
    expect(pidToTrackedSession.get(404)?.happySessionId).toBe('PID-404');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('keeps webhook-timeout error when PID is not tracked', () => {
    const pidToTrackedSession = new Map<number, TrackedSession>();
    const warn = vi.fn();
    const result: SpawnSessionResult = {
      type: 'error',
      errorCode: SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT,
      errorMessage: 'timed out',
    };

    const resolved = resolveSpawnWebhookResult({
      pid: 404,
      result,
      pidToTrackedSession,
      warn,
    });

    expect(resolved).toEqual(result);
    expect(warn).not.toHaveBeenCalled();
  });
});
