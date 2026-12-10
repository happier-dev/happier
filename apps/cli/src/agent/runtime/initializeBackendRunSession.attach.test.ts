import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { AgentState, Metadata } from '@/api/types';
import { initializeBackendRunSession } from './initializeBackendRunSession';
import { logger } from '@/ui/logger';

describe('initializeBackendRunSession attachment', () => {
  it('attributes runner construction when the daemon has already committed the Session', async () => {
    const log = vi.spyOn(logger, 'infoFile');
    onTestFinished(() => log.mockRestore());
    let metadata = { startedBy: 'daemon', path: '/repo' } as Metadata;
    const state = { controlledByUser: false } as AgentState;
    const session = {
      sessionId: 'committed-session',
      ensureMetadataSnapshot: async () => metadata,
      getMetadataSnapshot: () => metadata,
      waitForMetadataUpdate: async () => undefined,
      updateMetadata: async (update: (current: Metadata) => Metadata) => { metadata = update(metadata); },
      close: async () => undefined,
    } as unknown as ApiSessionClient;

    const result = await initializeBackendRunSession({
      api: {
        sessionSyncClient: () => session,
      },
      existingSessionId: session.sessionId,
      sessionAttachSecret: { encryptionMode: 'plain', snapshot: {
        metadata, metadataVersion: 1, agentState: state, agentStateVersion: 1,
        sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
      } },
      metadata, state, uiLogPrefix: '[committed]',
      startupMetadataOverrides: { permissionModeOverride: null },
    }, {
      reportSessionToDaemonIfRunningFn: async () => undefined,
      persistTerminalAttachmentInfoIfNeededFn: async () => undefined,
      sendTerminalFallbackMessageIfNeededFn: () => undefined,
    });

    expect(result.attachedToExistingSession).toBe(false);
    expect(log.mock.calls.filter(([label]) => label === '[session-construction] Startup phase')
      .map(([, data]) => data)).toEqual([
      'entered', 'runner_ownership', 'attach_material', 'session_client',
      'attach_snapshot', 'attach_metadata', 'startup_side_effects',
    ].map(phase => expect.objectContaining({ phase, durationMs: expect.any(Number) })));
  });

  it('refuses startup when the daemon has not supplied a Session', async () => {
    const sessionSyncClient = vi.fn();
    await expect(initializeBackendRunSession({ api: { sessionSyncClient },
      metadata: {} as Metadata, state: {}, uiLogPrefix: '[missing Session]',
      startupMetadataOverrides: { permissionModeOverride: null },
    })).rejects.toMatchObject({ code: 'backend_run_session_unavailable' });
    expect(sessionSyncClient).not.toHaveBeenCalled();
  });
});
