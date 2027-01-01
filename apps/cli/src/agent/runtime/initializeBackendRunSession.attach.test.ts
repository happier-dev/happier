import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { AgentState, Metadata } from '@/api/types';
import { initializeBackendRunSession } from './initializeBackendRunSession';
import { DaemonSessionReadinessError, reportSessionToDaemonIfRunning } from './startupSideEffects';
import { configuration } from '@/configuration';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { withSessionRunnerOwnership } from '@/daemon/sessionRunnerLock';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { writeTerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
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
      canWriteOwnerMetadata: () => true,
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

  it.each(['present', 'missing'] as const)('leaves the start to the daemon when the runner holds only the Session key (snapshot %s)', async snapshot => {
    const stored = { startedBy: 'daemon', path: '/repo', lifecycleState: 'stopped' } as Metadata;
    const state = { controlledByUser: false } as AgentState;
    const refused: string[] = [];
    const session = {
      sessionId: 'protected-session',
      ensureMetadataSnapshot: async () => {
        if (snapshot === 'missing') throw new Error('snapshot unavailable');
        return stored;
      },
      getMetadataSnapshot: () => snapshot === 'missing' ? null : stored,
      waitForMetadataUpdate: async () => undefined,
      canWriteOwnerMetadata: () => false,
      updateMetadata: async () => {
        refused.push('metadata_privacy_upgrade_required');
        throw Object.assign(new Error('Session-key writer cannot change owner metadata'), { code: 'metadata_privacy_upgrade_required' });
      },
      close: async () => undefined,
    } as unknown as ApiSessionClient;
    const reported: Metadata[] = [];

    await initializeBackendRunSession({
      api: { sessionSyncClient: () => session },
      existingSessionId: session.sessionId,
      sessionAttachSecret: { encryptionMode: 'plain', snapshot: {
        metadata: stored, metadataVersion: 1, agentState: state, agentStateVersion: 1,
        sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
      } },
      metadata: { startedBy: 'daemon', path: '/repo', hostPid: 4242, lifecycleState: 'running' } as Metadata,
      state, uiLogPrefix: '[protected]',
      startupMetadataOverrides: { permissionModeOverride: null },
    }, {
      reportSessionToDaemonIfRunningFn: async ({ metadata }) => { reported.push(metadata); },
      persistTerminalAttachmentInfoIfNeededFn: async () => undefined,
      sendTerminalFallbackMessageIfNeededFn: () => undefined,
    });

    expect(refused).toEqual([]);
    expect(reported).toEqual([expect.objectContaining({ hostPid: 4242, lifecycleState: 'running' })]);
  });

  it.each([
    { startedBy: 'terminal', canWrite: true },
    { startedBy: 'daemon', canWrite: false },
  ] as const)('reports the current process when reopening a Session from $startedBy', async ({ startedBy, canWrite }) => {
    let stored = createTestMetadata({ startedBy, version: '0.2.29' });
    const state = { controlledByUser: false };
    const sessionId = `reopened-from-${startedBy}`;
    const session = {
      sessionId,
      ensureMetadataSnapshot: async () => stored,
      canWriteOwnerMetadata: () => canWrite,
      getMetadataSnapshot: () => stored,
      updateMetadata: async (update: (current: Metadata) => Metadata) => {
        if (!canWrite) throw new Error('The runner does not have the owner key');
        stored = update(stored);
      },
      close: async () => undefined,
    } as unknown as ApiSessionClient;
    const reports: Metadata[] = [];
    const result = await initializeBackendRunSession({
      api: { sessionSyncClient: () => session },
      existingSessionId: sessionId,
      sessionAttachSecret: { encryptionMode: 'plain', snapshot: {
        metadata: stored, metadataVersion: 1, agentState: state, agentStateVersion: 1,
      } },
      metadata: createTestMetadata({ startedBy, hostPid: process.pid, version: configuration.currentCliVersion }),
      state, uiLogPrefix: '[reopen]', requireDaemonAckOnAttach: true,
      startupMetadataOverrides: { permissionModeOverride: null },
    }, {
      reportSessionToDaemonIfRunningFn: report => reportSessionToDaemonIfRunning(report, {
        notifyDaemonSessionStartedFn: async (_id, metadata) => {
          reports.push(metadata);
          return { status: 'ok' };
        },
      }),
    });

    expect(result.attachedToExistingSession).toBe(true);
    expect(stored.version).toBe('0.2.29');
    expect(reports.map(metadata => metadata.version)).toEqual([configuration.currentCliVersion]);
  });

  it.each([
    { launch: 'resume', expectedCutoff: 5_000 },
    { launch: 'terminal handover', expectedCutoff: undefined },
    { launch: 'outside Session takeover', expectedCutoff: undefined },
  ] as const)('publishes the owner cutoff for $launch', async ({ launch, expectedCutoff }) => {
    await withConfiguredDaemonTestHome({ prefix: 'startup-own-work-' }, async ({ homeDir }) => {
      const sessionId = 'retained-session';
      let stored = createTestMetadata({ startedBy: 'daemon', lifecycleState: 'stopped', lifecycleStateSince: 5_000 });
      if (launch === 'terminal handover') {
        const attachment = await writeTerminalHostAttachmentInfo({
          happyHomeDir: homeDir, sessionId,
          handle: { kind: 'tmux', sessionName: 'work', paneId: '%1',
            attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' } },
        });
        stored = { ...stored, lifecycleState: 'running', terminal: { mode: 'tmux', tmux: { target: 'work:%1' },
          controlServiceabilityV1: { v: 1, attachmentId: attachment.attachmentId, state: 'servable', observedAt: 5_000 },
        } };
      }
      const takeover = launch === 'outside Session takeover';
      if (takeover) {
        stored = { ...stored, startedBy: undefined, externalSessionV1: {
          v: 1, agentId: 'codex', machineId: 'machine-1', remoteSessionId: 'remote-1', linkedAtMs: 1_000,
          source: { kind: 'codexHome', home: 'user' },
        } };
      }
      const state = { controlledByUser: false };
      const session = {
        sessionId,
        ensureMetadataSnapshot: async () => stored,
        getMetadataSnapshot: () => stored,
        canWriteOwnerMetadata: () => true,
        updateMetadata: async (update: (current: Metadata) => Metadata) => { stored = update(stored); },
        close: async () => undefined,
      } as unknown as ApiSessionClient;
      const result = await withSessionRunnerOwnership(() => initializeBackendRunSession({
        api: { sessionSyncClient: () => session },
        existingSessionId: sessionId,
        sessionAttachSecret: { encryptionMode: 'plain', snapshot: {
          metadata: stored, metadataVersion: 1, agentState: state, agentStateVersion: 1,
        } },
        metadata: createTestMetadata({ startedBy: 'daemon', terminal: { mode: 'plain' } }),
        state, uiLogPrefix: '[resume]', startupMetadataOverrides: { permissionModeOverride: null },
        ...(launch === 'terminal handover' ? { retainedTerminalRecovery: 'adopt' as const } : {}),
        deferOwnerStartupMetadata: takeover,
      }, {
        nowFn: () => 10_000,
        reportSessionToDaemonIfRunningFn: async () => undefined,
        persistTerminalAttachmentInfoIfNeededFn: async () => undefined,
        sendTerminalFallbackMessageIfNeededFn: () => undefined,
      }));
      if (takeover) {
        expect(stored.lifecycleState).toBe('stopped');
        expect(result.publishDeferredOwnerStartupMetadata).toBeDefined();
        // Takeover claims the outside Session before its owner start is published.
        stored = { ...stored, startedBy: 'daemon' };
        await result.publishDeferredOwnerStartupMetadata?.();
      }
      expect(stored).toMatchObject({ lifecycleState: 'running', lifecycleStateSince: 10_000 });
      expect(stored.previousOwnWorkEndedAtMs).toBe(expectedCutoff);
      if (launch === 'terminal handover') expect(stored.terminal?.mode).toBe('tmux');
    });
  });

  it('reports a start the daemon never acknowledged as ended by the host', async () => {
    let metadata = { startedBy: 'daemon', path: '/repo', hostPid: process.pid } as Metadata;
    const mutations: unknown[] = [];
    const session = {
      sessionId: 'committed-session',
      ensureMetadataSnapshot: async () => metadata,
      getMetadataSnapshot: () => metadata,
      waitForMetadataUpdate: async () => undefined,
      refreshSessionSnapshotFromServerRequired: async () => undefined,
      updateMetadata: async (update: (current: Metadata) => Metadata) => { metadata = update(metadata); },
      enqueueSessionTurnMutation: async (mutation: unknown) => { mutations.push(mutation); },
      canWriteOwnerMetadata: () => true,
      getWorkDepth: () => 1,
      close: async () => undefined,
    } as unknown as ApiSessionClient;
    const state = { controlledByUser: false } as AgentState;

    await expect(initializeBackendRunSession({
      api: { sessionSyncClient: () => session },
      existingSessionId: session.sessionId,
      sessionAttachSecret: { encryptionMode: 'plain', snapshot: {
        metadata, metadataVersion: 1, agentState: state, agentStateVersion: 1,
        sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } },
      } },
      metadata, state, uiLogPrefix: '[unacknowledged]', requireDaemonAckOnAttach: true,
      startupMetadataOverrides: { permissionModeOverride: null },
    }, {
      reportSessionToDaemonIfRunningFn: async () => { throw new DaemonSessionReadinessError('no answer'); },
      persistTerminalAttachmentInfoIfNeededFn: async () => undefined,
      sendTerminalFallbackMessageIfNeededFn: () => undefined,
    })).rejects.toBeInstanceOf(DaemonSessionReadinessError);

    expect(mutations).toEqual([
      expect.objectContaining({ action: 'begin', initiator: 'host', workDepth: 1 }),
      expect.objectContaining({ action: 'fail' }),
    ]);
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
