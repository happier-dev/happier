import { describe, expect, it, vi } from 'vitest';

import {
  ExternalSessionPersistedTakeoverPreflightError,
  ExternalSessionTakeoverHomeRefusal,
} from '@/session/actions/externalSessions/persistedTakeoverPreflightError';
import { logger } from '@/ui/logger';

import { createDaemonControlApp } from './controlServer';

vi.mock('@/ui/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn() },
}));

describe('daemon control server: takeover admission refusal', () => {
  it.each([
    {
      makeError: (message: string) => new ExternalSessionPersistedTakeoverPreflightError('external_process_active', message),
      diagnosticCode: 'external_process_active',
      responseCode: 'external_process_active',
    },
    {
      makeError: (message: string) => new ExternalSessionTakeoverHomeRefusal('invalid_state', message),
      diagnosticCode: 'invalid_state',
      responseCode: 'invalid_state',
    },
    {
      makeError: (message: string) => Object.assign(new Error(message), { code: 'ECONNRESET' }),
      diagnosticCode: 'ECONNRESET',
      responseCode: 'persisted_takeover_admission_failed',
    },
  ])('reports $diagnosticCode without exposing raw errors at session-started ingress', async ({ makeError, diagnosticCode, responseCode }) => {
    const privateSessionId = 'session-private-startup-identity';
    const privateStartupError = `startup failed for ${privateSessionId}`;
    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'machine_local',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success', sessionId: privateSessionId }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      admitPersistedTakeover: async () => {
        throw makeError(privateStartupError);
      },
      controlToken: 'test-token',
    });

    try {
      await app.ready();
      vi.mocked(logger.debug).mockClear();
      const persistedTakeover = await app.inject({
        method: 'POST',
        url: '/session-started',
        headers: {
          'Content-Type': 'application/json',
          'x-happier-daemon-token': 'test-token',
        },
        payload: JSON.stringify({
          sessionId: privateSessionId,
          metadata: {},
          persistedTakeoverAdmission: {
            mode: 'external_linked',
            operationId: 'private-operation',
            attemptId: 'private-attempt',
            phase: 'admit',
            publisherPrecondition: {
              machineId: 'machine_local',
              committedFenceMs: 1,
              publisherGeneration: '1',
            },
          },
        }),
      });

      expect(persistedTakeover.statusCode).toBe(503);
      expect(persistedTakeover.json()).toEqual({
        status: 'error',
        errorCode: responseCode,
      });
      const calls = vi.mocked(logger.debug).mock.calls;
      expect(calls).toContainEqual([expect.any(String), expect.objectContaining({ errorCode: diagnosticCode })]);
      const diagnostics = JSON.stringify(calls, (_key, value: unknown) => value instanceof Error
        ? { message: value.message, stack: value.stack }
        : value);
      expect(diagnostics).not.toContain(privateSessionId);
      expect(diagnostics).not.toContain(privateStartupError);
    } finally {
      await app.close();
    }
  });
});
