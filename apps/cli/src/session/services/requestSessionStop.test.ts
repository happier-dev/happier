import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { markRpcRequestDisposition } from '@happier-dev/sync-client/rpc/rpcDisposition';

import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { reloadConfiguration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
// Load the real CLI graph during collection, not inside each timed stop operation.
// Configuration has an explicit reload boundary for the per-test Happier home.
import './requestSessionStop';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const {
  fetchSessionByIdCompatMock,
  isPidSafeHappySessionProcessMock,
  listSessionMarkersMock,
  removeSessionMarkerMock,
  resolveSessionIdOrPrefixMock,
  callMachineRpcMock,
  stopDaemonSessionMock,
  waitForTrackedRunnerProcessesExitMock,
  disposeTerminalHostMock,
  updateSessionMetadataWithRetryMock,
  persistedMetadata,
} = vi.hoisted(() => ({
  fetchSessionByIdCompatMock: vi.fn(),
  isPidSafeHappySessionProcessMock: vi.fn(),
  listSessionMarkersMock: vi.fn(),
  removeSessionMarkerMock: vi.fn(),
  resolveSessionIdOrPrefixMock: vi.fn(),
  callMachineRpcMock: vi.fn(),
  stopDaemonSessionMock: vi.fn(),
  waitForTrackedRunnerProcessesExitMock: vi.fn(),
  disposeTerminalHostMock: vi.fn(async () => undefined),
  updateSessionMetadataWithRetryMock: vi.fn(),
  persistedMetadata: { current: {} as Record<string, unknown> },
}));

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  stopDaemonSession: stopDaemonSessionMock,
}));

vi.mock('@/daemon/pidSafety', () => ({
  isPidSafeHappySessionProcess: isPidSafeHappySessionProcessMock,
}));

vi.mock('@/daemon/sessionRegistry', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/sessionRegistry')>(),
  listSessionMarkers: listSessionMarkersMock,
  removeSessionMarker: removeSessionMarkerMock,
}));

vi.mock('@/session/query/resolveSessionId', () => ({
  resolveSessionIdOrPrefix: resolveSessionIdOrPrefixMock,
}));

vi.mock('@/session/transport/rpc/machineRpc', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/machineRpc')>(),
  callMachineRpc: callMachineRpcMock,
}));

vi.mock('@/session/transport/http/sessionsHttp', () => ({
  fetchSessionByIdCompat: fetchSessionByIdCompatMock,
}));

vi.mock('@/daemon/sessions/waitForTrackedRunnerProcessesExit', () => ({
  waitForTrackedRunnerProcessesExit: waitForTrackedRunnerProcessesExitMock,
}));

vi.mock('@/integrations/terminal/host/defaultAdapters', () => ({
  createDefaultTerminalHostAdapterInventory: vi.fn(async () => ({
    adapters: {
      zellij: { kind: 'zellij', dispose: disposeTerminalHostMock },
      pty: { kind: 'pty', dispose: disposeTerminalHostMock },
    },
  })),
}));

vi.mock('@/session/metadata/updateSessionMetadataWithRetry', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/session/metadata/updateSessionMetadataWithRetry')>(),
  updateSessionMetadataWithRetry: updateSessionMetadataWithRetryMock,
}));

describe('requestSessionStop', () => {
  let happyHomeDir = '';
  const previousHappyHomeDir = process.env.HAPPIER_HOME_DIR;

  beforeEach(async () => {
    happyHomeDir = await createTempDir('happier-request-session-stop-');
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    reloadConfiguration();

    fetchSessionByIdCompatMock.mockReset();
    isPidSafeHappySessionProcessMock.mockReset();
    listSessionMarkersMock.mockReset();
    removeSessionMarkerMock.mockReset();
    resolveSessionIdOrPrefixMock.mockReset();
    callMachineRpcMock.mockReset();
    stopDaemonSessionMock.mockReset();
    waitForTrackedRunnerProcessesExitMock.mockReset();
    waitForTrackedRunnerProcessesExitMock.mockResolvedValue(false);
    disposeTerminalHostMock.mockClear();
    // Terminal retirement now reads fresh Home currentness before its metadata CAS.
    // Keep that network boundary explicit while exercising the real retirement owner.
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (!String(url).endsWith('/v1/account/encryption/currentness')) {
        throw new Error(`Unexpected Stop fixture HTTP read: ${String(url)}`);
      }
      return { status: 200, data: AccountEncryptionCurrentnessResponseSchema.parse({
        // Every sign-in below holds encryption keys, so its Home reports an encrypted Account.
        mode: 'e2ee', version: 1, updatedAt: 1,
        signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content',
      }) };
    });
    persistedMetadata.current = {};
    updateSessionMetadataWithRetryMock.mockReset();
    updateSessionMetadataWithRetryMock.mockImplementation(async ({ updater }: {
      updater: (metadata: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>>;
    }) => {
      persistedMetadata.current = await updater(persistedMetadata.current);
      return { version: 2, metadata: persistedMetadata.current };
    });
  });

  it('returns an identity-resolution failure before attempting any physical stop', async () => {
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: false,
      code: 'session_id_ambiguous',
      candidates: ['sess-a', 'sess-b'],
    });

    const { requestSessionStop } = await import('./requestSessionStop');
    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: 'sess',
    })).resolves.toEqual({
      ok: false,
      code: 'session_id_ambiguous',
      candidates: ['sess-a', 'sess-b'],
    });

    expect(callMachineRpcMock).not.toHaveBeenCalled();
    expect(stopDaemonSessionMock).not.toHaveBeenCalled();
    expect(listSessionMarkersMock).not.toHaveBeenCalled();
  });

  it('routes a stop only to the exact machine recorded by the session', async () => {
    const sessionId = 'sess_remote_machine_stop';
    const credentials = {
      token: 'token_test',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
    };
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: { id: sessionId, active: true, machineId: 'machine-owning-session' },
    });
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: false });
    callMachineRpcMock.mockResolvedValue({ status: 'stopped' });

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: true,
    });
    expect(callMachineRpcMock).toHaveBeenCalledOnce();
    expect(callMachineRpcMock).toHaveBeenCalledWith({
      credentials,
      machineId: 'machine-owning-session',
      requestId: expect.any(String),
      method: 'stop-session',
      timeoutMs: null,
      request: { sessionId, stopIntent: 'explicit_stop' },
      authorization: { kind: 'session.write', sessionId },
    });
    expect(stopDaemonSessionMock).not.toHaveBeenCalled();
    expect(listSessionMarkersMock).not.toHaveBeenCalled();
  });

  it('persists explicit Stop intent before asking the owning machine to signal the runner', async () => {
    const sessionId = 'sess_durable_stop_intent';
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: { id: sessionId, active: true, machineId: 'machine-owning-session' },
    });
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: false });
    callMachineRpcMock.mockImplementation(async () => {
      expect(persistedMetadata.current).toMatchObject({
        sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestedAtMs: expect.any(Number) },
      });
      return { status: 'stopped' };
    });

    const { requestSessionStop } = await import('./requestSessionStop');
    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toMatchObject({ ok: true, sessionId, stopped: true });
    expect(callMachineRpcMock).toHaveBeenCalledOnce();
  });

  it('does not turn a lifecycle cleanup stop into a person Stop hold', async () => {
    const sessionId = 'sess_lifecycle_cleanup';
    resolveSessionIdOrPrefixMock.mockResolvedValue({ ok: true, sessionId,
      rawSession: { id: sessionId, active: true, machineId: 'machine-owning-session' } });
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: false });
    callMachineRpcMock.mockResolvedValue({ status: 'stopped' });

    const { requestSessionStop } = await import('./requestSessionStop');
    await expect(requestSessionStop({
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
      stopIntent: 'lifecycle_control',
    })).resolves.toMatchObject({ ok: true, sessionId, stopped: true });
    expect(updateSessionMetadataWithRetryMock).not.toHaveBeenCalled();
    expect(callMachineRpcMock).toHaveBeenCalledOnce();
  });

  it('reports the exact target daemon as unavailable without trying caller-local control', async () => {
    const sessionId = 'sess_remote_machine_unavailable';
    const credentials = {
      token: 'token_test',
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) },
    };
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: { id: sessionId, active: true, machineId: 'machine-owning-session' },
    });
    await updateMachineRegistration(() => ({ machineId: 'machine-caller-local' }));
    callMachineRpcMock.mockRejectedValue(markRpcRequestDisposition(new Error('Machine RPC target unavailable'), 'notSent'));

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop', credentials, idOrPrefix: sessionId })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: {
        status: 'physical_stop_unconfirmed',
        reason: 'target_daemon_unavailable',
      },
      effectAttempted: false,
      failureCause: { phase: 'stop.owner_rpc', errorClass: 'Error', errorCode: null, httpStatus: null },
    });
    expect(stopDaemonSessionMock).not.toHaveBeenCalled();
    expect(listSessionMarkersMock).not.toHaveBeenCalled();
  });

  it.each([
    { disposition: 'notSent', reason: null, stopIntent: 'explicit_stop' },
    { disposition: 'notSent', reason: null, stopIntent: 'lifecycle_control' },
    { disposition: 'outcomeUnknown', reason: 'transport_ambiguous', stopIntent: 'explicit_stop' },
    { disposition: 'receiver reply', reason: 'runner_signal_incomplete', stopIntent: 'explicit_stop' },
  ] as const)('uses the owning local Machine only when the RPC disposition proves no dispatch ($disposition, $stopIntent)', async ({ disposition, reason, stopIntent }) => {
    const sessionId = 'sess_caller_local_machine';
    const machineId = 'machine-caller-local';
    await updateMachineRegistration(() => ({ machineId }));
    resolveSessionIdOrPrefixMock.mockResolvedValue({ ok: true, sessionId,
      rawSession: { id: sessionId, active: true, machineId } });
    if (disposition === 'receiver reply') {
      callMachineRpcMock.mockResolvedValue({ status: 'incomplete', reason, effectAttempted: false });
    } else {
      callMachineRpcMock.mockRejectedValue(markRpcRequestDisposition(new Error('Machine acknowledgement unavailable'), disposition));
    }
    stopDaemonSessionMock.mockResolvedValue({ status: 'stopped' });
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: false });
    listSessionMarkersMock.mockResolvedValue([]);

    const { requestSessionStop } = await import('./requestSessionStop');
    const result = await requestSessionStop({ stopIntent,
      credentials: { token: 'token_test', encryption: null }, idOrPrefix: sessionId });
    if (disposition === 'notSent') {
      expect(result).toMatchObject({ ok: true, sessionId, stopped: true });
      if (stopIntent === 'lifecycle_control') {
        expect(stopDaemonSessionMock).toHaveBeenCalledWith(sessionId, { stopIntent });
      } else {
        expect(stopDaemonSessionMock).toHaveBeenCalledWith(sessionId, { stoppedByPerson: true });
      }
    } else {
      expect(result).toMatchObject({ ok: true, sessionId, stopped: false,
        stopOutcome: { status: 'physical_stop_unconfirmed', reason } });
      expect(stopDaemonSessionMock).not.toHaveBeenCalled();
      expect(listSessionMarkersMock).not.toHaveBeenCalled();
    }
  });

  afterEach(async () => {
    if (previousHappyHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = previousHappyHomeDir;

    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
      happyHomeDir = '';
    }
    vi.restoreAllMocks();
  });

  it('keeps marker PID reuse diagnostics out of stdout when stopping from a JSON command path', async () => {
    const sessionId = 'sess_marker_pid_reuse';
    const markerPid = 12345;
    resolveSessionIdOrPrefixMock.mockResolvedValue({ ok: true, sessionId });
    stopDaemonSessionMock.mockResolvedValue({ status: 'not_found' });
    listSessionMarkersMock.mockResolvedValue([
      {
        pid: markerPid,
        happySessionId: sessionId,
        happyHomeDir,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        startedBy: 'terminal',
        processCommandHash: 'a'.repeat(64),
        respawn: {
          version: 1,
          directory: '/tmp/project',
          terminal: { mode: 'plain' },
        },
      },
    ]);
    isPidSafeHappySessionProcessMock.mockResolvedValue(false);
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: false });

    const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    const result = await requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    });

    expect(result).toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'runner_signal_incomplete' },
    });
    expect(isPidSafeHappySessionProcessMock).toHaveBeenCalledWith({
      pid: markerPid,
      expectedProcessCommandHash: 'a'.repeat(64),
    });
    expect(consoleLogSpy).not.toHaveBeenCalled();
  }, 120_000);

  it('does not start marker fallback when daemon stop completion is transport-ambiguous', async () => {
    const sessionId = 'sess_ambiguous_daemon_stop';
    resolveSessionIdOrPrefixMock.mockResolvedValue({ ok: true, sessionId });
    stopDaemonSessionMock.mockRejectedValue(new Error('local control timeout'));
    listSessionMarkersMock.mockResolvedValue([{ pid: 12346, happySessionId: sessionId, startedBy: 'terminal' }]);
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: false });

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'transport_ambiguous' },
      failureCause: { phase: 'stop.local_daemon', errorClass: 'Error', errorCode: null, httpStatus: null },
    });

    expect(isPidSafeHappySessionProcessMock).not.toHaveBeenCalled();
  });

  it('distinguishes a proven physical stop when relay inactivity is not yet observed', async () => {
    const sessionId = 'sess_projection_unconfirmed';
    resolveSessionIdOrPrefixMock.mockResolvedValue({ ok: true, sessionId });
    stopDaemonSessionMock.mockResolvedValue({ status: 'stopped' });
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: true });
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');
    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: {
        status: 'stopped_projection_unconfirmed',
        reason: 'relay_inactive_not_observed',
      },
    });

    expect(isPidSafeHappySessionProcessMock).not.toHaveBeenCalled();
  });

  async function configureExactTransportAmbiguousHost(input: Readonly<{
    sessionId: string;
    attachmentId: string;
  }>): Promise<void> {
    resolveSessionIdOrPrefixMock.mockResolvedValue({ ok: true, sessionId: input.sessionId });
    stopDaemonSessionMock.mockRejectedValue(new Error('local control timeout'));
    waitForTrackedRunnerProcessesExitMock.mockResolvedValue(true);
    isPidSafeHappySessionProcessMock.mockResolvedValue(true);
    vi.spyOn(process, 'kill').mockImplementation(() => true as never);
    listSessionMarkersMock.mockResolvedValue([{
      trackingKey: legacyPidSessionTrackingKey(12350),
      pid: 12350,
      happySessionId: input.sessionId,
      startedBy: 'daemon',
      processCommandHash: 'a'.repeat(64),
      respawn: {
        version: 1,
        directory: '/tmp/project',
        terminal: { mode: 'zellij' },
      },
    }]);
    fetchSessionByIdCompatMock.mockResolvedValue({
      id: input.sessionId,
      active: false,
      metadata: '{}',
      metadataVersion: 1,
      encryptionMode: 'plain',
      dataEncryptionKey: null,
    });
    const sessionsDir = join(happyHomeDir, 'terminal', 'sessions');
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(join(sessionsDir, `${input.sessionId}.host.json`), JSON.stringify({
      version: 2,
      attachmentId: input.attachmentId,
      sessionId: input.sessionId,
      handle: {
        attachmentId: input.attachmentId,
        kind: 'zellij',
        sessionName: 'preserved-host',
        paneId: 'terminal_1',
        socketDir: '/tmp/preserved-zellij',
        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
      },
      updatedAt: 1,
    }), 'utf8');
  }

  async function configureExactWindowsMarkerHost(input: Readonly<{
    sessionId: string;
    attachmentId: string;
    daemonResult: 'not_found' | 'transport_ambiguous';
  }>): Promise<void> {
    resolveSessionIdOrPrefixMock.mockResolvedValue({ ok: true, sessionId: input.sessionId });
    if (input.daemonResult === 'not_found') {
      stopDaemonSessionMock.mockResolvedValue({ status: 'not_found' });
    } else {
      stopDaemonSessionMock.mockRejectedValue(new Error('local control timeout'));
    }
    waitForTrackedRunnerProcessesExitMock.mockResolvedValue(true);
    listSessionMarkersMock.mockResolvedValue([{
      trackingKey: legacyPidSessionTrackingKey(12351),
      pid: 12351,
      happySessionId: input.sessionId,
      startedBy: 'daemon',
      processCommandHash: 'b'.repeat(64),
      metadata: {
        terminal: {
          mode: 'windows_console',
          requested: 'windows_terminal',
          fallbackReason: 'wt.exe unavailable',
          controlServiceabilityV1: {
            v: 1,
            attachmentId: input.attachmentId,
            state: 'recoverable_unservable',
            observedAt: 100,
          },
        },
      },
      respawn: {
        version: 1,
        directory: 'C:\\project',
        terminal: { mode: 'windows_terminal' },
        windowsRemoteSessionLaunchMode: 'windows_terminal',
      },
    }]);
    fetchSessionByIdCompatMock.mockResolvedValue({
      id: input.sessionId,
      active: false,
      metadata: '{}',
      metadataVersion: 1,
      encryptionMode: 'plain',
      dataEncryptionKey: null,
    });
    const sessionsDir = join(happyHomeDir, 'terminal', 'sessions');
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(join(sessionsDir, `${input.sessionId}.host.json`), JSON.stringify({
      version: 2,
      attachmentId: input.attachmentId,
      sessionId: input.sessionId,
      handle: {
        attachmentId: input.attachmentId,
        kind: 'pty',
        sessionName: 'preserved-windows-host',
        attachMetadata: { attachStrategy: 'terminal_host', topology: 'exclusive', locality: 'same_machine', liveProbe: 'required' },
      },
      updatedAt: 1,
    }), 'utf8');
  }

  it('retires matching serviceability when transport ambiguity falls back to an exact preserved host', async () => {
    const sessionId = 'sess_transport_exact';
    const attachmentId = 'attachment-transport-exact';
    await configureExactTransportAmbiguousHost({ sessionId, attachmentId });
    persistedMetadata.current = {
      terminal: {
        mode: 'zellij',
        controlServiceabilityV1: {
          v: 1,
          attachmentId,
          state: 'recoverable_unservable',
          observedAt: 100,
          reason: 'control_descriptor_missing',
        },
      },
    };
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({ ok: true, sessionId, stopped: true });
    expect(disposeTerminalHostMock).toHaveBeenCalledTimes(1);
    expect(persistedMetadata.current).toMatchObject({
      terminal: {
        mode: 'zellij',
        controlServiceabilityV1: {
          attachmentId,
          state: 'unknown',
          reason: 'attachment_retired',
          retired: true,
        },
      },
    });
  });

  it('removes daemon-retained custody markers after a confirmed stop', async () => {
    const sessionId = 'sess_daemon_marker_cleanup';
    const markerPid = 12350;
    const processCommandHash = 'a'.repeat(64);
    await configureExactTransportAmbiguousHost({ sessionId, attachmentId: 'attachment-daemon-marker-cleanup' });
    const { readSessionMarker, writeSessionMarker } = await import('@/daemon/sessionRegistry');
    await writeSessionMarker({
      trackingKey: legacyPidSessionTrackingKey(markerPid), pid: markerPid,
      happySessionId: sessionId,
      startedBy: 'daemon',
      processCommandHash,
      respawn: {
        version: 1,
        directory: '/tmp/project',
        terminal: { mode: 'zellij' },
      },
    });

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');
    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({ ok: true, sessionId, stopped: true });

    await expect(readSessionMarker(legacyPidSessionTrackingKey(markerPid))).resolves.toBeNull();
  });

  it.each(['not_found', 'transport_ambiguous'] as const)(
    'retires the marker-authored actual Windows mode through the %s fallback',
    async (daemonResult) => {
      const sessionId = `sess_windows_marker_${daemonResult}`;
      const attachmentId = `attachment-windows-marker-${daemonResult}`;
      await configureExactWindowsMarkerHost({ sessionId, attachmentId, daemonResult });
      const { reloadConfiguration } = await import('@/configuration');
      reloadConfiguration();
      const { requestSessionStop } = await import('./requestSessionStop');

      await expect(requestSessionStop({ stopIntent: 'explicit_stop',
        credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
        idOrPrefix: sessionId,
      })).resolves.toEqual({ ok: true, sessionId, stopped: true });

      expect(disposeTerminalHostMock).toHaveBeenCalledTimes(1);
      expect(persistedMetadata.current).toMatchObject({
        terminal: {
          mode: 'windows_console',
          controlServiceabilityV1: {
            attachmentId,
            state: 'unknown',
            reason: 'attachment_retired',
            retired: true,
          },
        },
      });
    },
  );

  it('preserves replacement serviceability during transport-ambiguous exact marker fallback', async () => {
    const sessionId = 'sess_transport_replacement';
    await configureExactTransportAmbiguousHost({ sessionId, attachmentId: 'attachment-retired' });
    persistedMetadata.current = {
      terminal: {
        mode: 'zellij',
        controlServiceabilityV1: { v: 1, attachmentId: 'attachment-replacement', state: 'servable', observedAt: 200 },
      },
    };
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({ ok: true, sessionId, stopped: true });
    expect(persistedMetadata.current).toMatchObject({
      terminal: { controlServiceabilityV1: { attachmentId: 'attachment-replacement', state: 'servable' } },
    });
  });

  it.each(['owned', 'borrowed'] as const)('does not let an ambiguous retry destroy an attachment replacing a %s host after the daemon request began', async (lifecycle) => {
    const sessionId = 'sess_transport_replaced_during_request';
    const originalAttachmentId = 'attachment-before-daemon-stop';
    const replacementAttachmentId = 'attachment-after-daemon-stop';
    await configureExactTransportAmbiguousHost({ sessionId, attachmentId: originalAttachmentId });
    const descriptorPath = join(happyHomeDir, 'terminal', 'sessions', `${sessionId}.host.json`);
    if (lifecycle === 'borrowed') {
      await writeFile(descriptorPath, JSON.stringify({
        version: 3, lifecycle, attachmentId: originalAttachmentId, sessionId,
        handle: {
          attachmentId: originalAttachmentId, kind: 'zellij', sessionName: 'preserved-host',
          paneId: 'terminal_1', socketDir: '/tmp/preserved-zellij',
          attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
        },
        updatedAt: 1,
      }), 'utf8');
    }
    stopDaemonSessionMock.mockImplementation(async () => {
      await writeFile(descriptorPath, JSON.stringify({
        version: 2,
        attachmentId: replacementAttachmentId,
        sessionId,
        handle: {
          attachmentId: replacementAttachmentId,
          kind: 'zellij',
          sessionName: 'replacement-host',
          paneId: 'terminal_2',
          socketDir: '/tmp/replacement-zellij',
          attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
        },
        updatedAt: 2,
      }), 'utf8');
      throw new Error('local control timeout');
    });
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'attachment_mismatch' },
    });
    expect(disposeTerminalHostMock).not.toHaveBeenCalled();
  });

  it('does not report full success when exact marker fallback cannot retire serviceability', async () => {
    const sessionId = 'sess_transport_retirement_failure';
    await configureExactTransportAmbiguousHost({ sessionId, attachmentId: 'attachment-retirement-failure' });
    vi.mocked(axios.get).mockRejectedValue(new Error('Retirement Account currentness unavailable'));
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: {
        status: 'stopped_cleanup_incomplete',
        reason: 'terminal_control_serviceability_retirement_failed',
      },
      failureCause: { phase: 'terminal_host.disposition.retirement', errorClass: 'Error',
        errorCode: null, httpStatus: null },
    });
    expect(disposeTerminalHostMock).toHaveBeenCalledTimes(1);
  });

  it('reports descriptor retirement failure as cleanup-incomplete after proven host destruction', async () => {
    const sessionId = 'sess_descriptor_retirement_failure';
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: { id: sessionId, active: true },
    });
    stopDaemonSessionMock.mockResolvedValue({
      status: 'incomplete',
      reason: 'terminal_attachment_descriptor_retirement_failed',
    });

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');
    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: {
        status: 'stopped_cleanup_incomplete',
        reason: 'terminal_attachment_descriptor_retirement_failed',
      },
    });
  });

  it.each([
    { status: 'incomplete', reason: 'runner_exit_timeout' },
    { status: 'incomplete', reason: 'process_owner_observation_unavailable',
      processFailure: { phase: 'tree_capture', reason: 'read_failed' } },
    { status: 'incomplete', reason: 'runner_exit_timeout', effectAttempted: false,
      failureCause: { phase: 'stop.plain_control_serviceability_retirement', errorClass: 'Error', errorCode: null, httpStatus: null } },
  ] as const)('preserves an incomplete daemon result despite inactive metadata ($reason)', async incomplete => {
    const sessionId = 'sess_incomplete_daemon_stop';
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: { id: sessionId, active: true },
    });
    stopDaemonSessionMock.mockResolvedValue(incomplete);
    listSessionMarkersMock.mockResolvedValue([{ pid: 12347, happySessionId: sessionId, startedBy: 'terminal' }]);
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: false });

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      ...('failureCause' in incomplete ? { failureCause: incomplete.failureCause, effectAttempted: incomplete.effectAttempted } : {}),
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: incomplete.reason,
        ...('processFailure' in incomplete ? { processFailure: incomplete.processFailure } : {}) },
    });

    expect(isPidSafeHappySessionProcessMock).not.toHaveBeenCalled();
    expect(fetchSessionByIdCompatMock).not.toHaveBeenCalled();
  });

  it('fails closed when a terminal-bearing marker has a corrupt host attachment descriptor', async () => {
    const sessionId = 'sess_corrupt_marker_host';
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: { id: sessionId, active: true },
    });
    stopDaemonSessionMock.mockResolvedValue({ status: 'not_found' });
    listSessionMarkersMock.mockResolvedValue([{
      pid: 12348,
      happySessionId: sessionId,
      startedBy: 'terminal',
      processCommandHash: 'a'.repeat(64),
      respawn: {
        version: 1,
        directory: '/tmp/project',
        terminal: { mode: 'tmux', tmux: { sessionName: 'owned-host' } },
      },
    }]);
    const sessionsDir = join(happyHomeDir, 'terminal', 'sessions');
    await mkdir(sessionsDir, { recursive: true });
    await writeFile(join(sessionsDir, `${sessionId}.host.json`), 'not-json', 'utf8');

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');
    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'missing_topology_proof' },
    });

    expect(removeSessionMarkerMock).not.toHaveBeenCalled();
    expect(fetchSessionByIdCompatMock).not.toHaveBeenCalled();
  });

  it('fails closed when a terminal-bearing marker survives but its host descriptor is absent', async () => {
    const sessionId = 'sess_missing_marker_host';
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: { id: sessionId, active: true },
    });
    stopDaemonSessionMock.mockResolvedValue({ status: 'not_found' });
    listSessionMarkersMock.mockResolvedValue([{
      pid: 12349,
      happySessionId: sessionId,
      startedBy: 'terminal',
      processCommandHash: 'a'.repeat(64),
      respawn: {
        version: 1,
        directory: '/tmp/project',
        terminal: { mode: 'zellij' },
      },
    }]);

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');
    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'missing_attachment_identity' },
    });

    expect(removeSessionMarkerMock).not.toHaveBeenCalled();
    expect(fetchSessionByIdCompatMock).not.toHaveBeenCalled();
  });
  /**
   * The user-blocking case: a Session created days ago whose runtime is long
   * gone. The stop target answers `not_found`, which is PROOF that no runtime
   * exists rather than a failure to determine it — provided the canonical
   * Session row agrees, which is the same fact this owner already accepts as a
   * confirmed stop after signalling a live runtime. Without the distinction a
   * cold Session can never satisfy a consumer that requires a confirmed stop,
   * because there is nothing left to signal.
   */
  it('confirms a cold Session as already stopped when the owning machine has no runtime', async () => {
    const sessionId = 'sess_cold_owning_machine';
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: { id: sessionId, active: false, machineId: 'machine-owning-session' },
    });
    callMachineRpcMock.mockResolvedValue({ status: 'not_found' });
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: false });

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' },
    });
  });

  it('confirms a cold Session as already stopped when caller-local control tracks nothing', async () => {
    const sessionId = 'sess_cold_caller_local';
    resolveSessionIdOrPrefixMock.mockResolvedValue({
      ok: true,
      sessionId,
      rawSession: { id: sessionId, active: false },
    });
    stopDaemonSessionMock.mockResolvedValue({ status: 'not_found' });
    listSessionMarkersMock.mockResolvedValue([]);
    fetchSessionByIdCompatMock.mockResolvedValue({ id: sessionId, active: false });

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { requestSessionStop } = await import('./requestSessionStop');

    await expect(requestSessionStop({ stopIntent: 'explicit_stop',
      credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      idOrPrefix: sessionId,
    })).resolves.toEqual({
      ok: true,
      sessionId,
      stopped: false,
      stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' },
    });
  });

  /**
   * The mirror that keeps the distinction real. `not_found` alone is not the
   * proof — the liveness observation is. A row that still reports the Session
   * running, and a row that cannot be read at all, are both "could not
   * determine" and must keep the unconfirmed status every consumer treats as
   * indeterminate.
   */
  it.each([
    ['the Session row still reports it running', async () => {
      fetchSessionByIdCompatMock.mockResolvedValue({ id: 'sess_cold_indeterminate', active: true });
    }],
    ['the Session row cannot be read at all', async () => {
      fetchSessionByIdCompatMock.mockRejectedValue(new Error('relay unreachable'));
    }],
  ] as const)(
    'keeps a not-found stop unconfirmed when %s',
    async (_label, primeLiveness) => {
      const sessionId = 'sess_cold_indeterminate';
      resolveSessionIdOrPrefixMock.mockResolvedValue({
        ok: true,
        sessionId,
        rawSession: { id: sessionId, active: true, machineId: 'machine-owning-session' },
      });
      callMachineRpcMock.mockResolvedValue({ status: 'not_found' });
      await primeLiveness();

      const { reloadConfiguration } = await import('@/configuration');
      reloadConfiguration();
      const { requestSessionStop } = await import('./requestSessionStop');

      await expect(requestSessionStop({ stopIntent: 'explicit_stop',
        credentials: { token: 'token_test', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
        idOrPrefix: sessionId,
      })).resolves.toEqual({
        ok: true,
        sessionId,
        stopped: false,
        stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_session_not_found' },
      });
    },
  );
});
