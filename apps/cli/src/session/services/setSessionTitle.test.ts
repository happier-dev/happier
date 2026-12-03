import { describe, expect, it, vi } from 'vitest';

import { setSessionTitle } from './setSessionTitle';

const { updateSessionMetadataForTargetMock } = vi.hoisted(() => ({
  updateSessionMetadataForTargetMock: vi.fn(),
}));

vi.mock('./updateSessionMetadataForTarget', () => ({
  updateSessionMetadataForTarget: (...args: unknown[]) => updateSessionMetadataForTargetMock(...args),
}));

describe('setSessionTitle', () => {
  it('preserves a manual rename made while the background request was running', async () => {
    const manualTitle = { summary: { text: 'My title', updatedAt: 20 } };
    updateSessionMetadataForTargetMock.mockImplementationOnce(async ({ updater }: {
      updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
    }) => ({ ok: true, sessionId: 's1', version: 3, metadata: updater(manualTitle) }));

    await expect(setSessionTitle({ credentials: { token: 'token' } as never, idOrPrefix: 's1', title: 'Late automatic title',
      backgroundTask: { startedAt: 10, expectedTitle: 'Previous automatic title' },
    })).resolves.toEqual({ ok: false, code: 'conflict' });
    expect(manualTitle).toEqual({ summary: { text: 'My title', updatedAt: 20 } });
  });

  it('routes display.title writes through the session-state target updater', async () => {
    updateSessionMetadataForTargetMock.mockImplementationOnce(async ({ updater }: {
      updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
    }) => ({
      ok: true,
      sessionId: 's1',
      version: 3,
      metadata: updater({
        summary: {
          text: 'Current',
          updatedAt: 10,
        },
      }),
    }));

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 's1',
      title: 'Renamed',
    })).resolves.toEqual({
      ok: true,
      sessionId: 's1',
      version: 3,
      metadata: {
        summary: {
          text: 'Renamed',
          updatedAt: expect.any(Number),
        },
      },
    });

    expect(updateSessionMetadataForTargetMock).toHaveBeenCalledWith(expect.objectContaining({
      credentials: { token: 'token' },
      idOrPrefix: 's1',
    }));
  });

  it('maps target metadata authorization failures through the session-state port contract', async () => {
    updateSessionMetadataForTargetMock.mockRejectedValueOnce(Object.assign(new Error('access denied'), {
      status: 403,
    }));

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 's1',
      title: 'Renamed',
    })).resolves.toEqual({ ok: false, code: 'forbidden' });
  });

  it('clears display.title through the same session-state target updater', async () => {
    updateSessionMetadataForTargetMock.mockImplementationOnce(async ({ updater }: {
      updater: (metadata: Record<string, unknown>) => Record<string, unknown>;
    }) => ({
      ok: true,
      sessionId: 's1',
      version: 4,
      metadata: updater({ summary: { text: 'Current', updatedAt: 10 } }),
    }));

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 's1',
      title: null,
    })).resolves.toEqual({ ok: true, sessionId: 's1', version: 4, metadata: {} });
  });

  it('maps target metadata retry exhaustion through the session-state port contract', async () => {
    updateSessionMetadataForTargetMock.mockRejectedValueOnce(Object.assign(
      new Error('Failed to update session metadata after 6 attempts'),
      { code: 'conflict' },
    ));

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 's1',
      title: 'Renamed',
    })).resolves.toEqual({ ok: false, code: 'conflict' });
  });

  it('preserves session lookup timeouts through the session-state port contract', async () => {
    updateSessionMetadataForTargetMock.mockResolvedValueOnce({
      ok: false,
      code: 'session_lookup_timeout',
    });

    await expect(setSessionTitle({
      credentials: { token: 'token' } as never,
      idOrPrefix: 'c123456789012345678901234',
      title: 'Renamed',
    })).resolves.toEqual({ ok: false, code: 'session_lookup_timeout' });
  });
});
