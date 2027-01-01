import { describe, expect, it, vi } from 'vitest';
import { createDeferred } from '@/testkit/async/deferred';

import { createDaemonControlApp } from './controlServer';
import { createDaemonAdmissionDrain } from './lifecycle/admissionDrain';
import { createStartingMachinePoolWorkers } from './lifecycle/startingMachinePoolWorkers';
import { createStopSession } from './sessions/stopSession';
import { applyTrackedSessionTurnLifecycle } from './sessions/applyTrackedSessionTurnLifecycle';
import type { TrackedSession } from './types';
import { admitDaemonForegroundAgentRuntime, releaseDaemonForegroundAgentRuntime } from './controlClient';
import { FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH, FOREGROUND_AGENT_RUNTIME_RELEASE_PATH } from './agentRuntime/foregroundAdmissionContract';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionConnectedServiceAuthSwitchReceiptSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

const foregroundRequest = {
  v: 1 as const, attemptId: 'attempt-1', sessionId: 'session-1', foregroundPid: process.pid,
  directory: '/workspace', agentId: 'codex',
  backendTarget: { kind: 'backend' as const, backendId: 'codex', sourceKind: 'built_in' as const },
};

describe('daemon control server quiescing producer routes', () => {
  it('shares the Session start count with Run admission and releases it on Run settlement', async () => {
    const placement = { startOrigin: 'automatic' as const, poolId: '00000000-0000-4000-8000-000000000001',
      maximumCpuBusyPercent: 70, minimumFreeMemoryPercent: 10, sessionsPerMachine: 1 };
    const startingWorkers = createStartingMachinePoolWorkers({ machineId: () => 'machine-local', readPressure: () => 'room' });
    const session = { trackingKey: legacyPidSessionTrackingKey(44_001), pid: 44_001,
      happySessionId: 'session', startedBy: 'daemon' as const,
      settleMachinePoolStart: () => startingWorkers.end('session:lead-a') };
    const app = createDaemonControlApp({
      getChildren: () => [session],
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'session' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      controlToken: 'test-token', machineId: 'machine-local', startingWorkers,
      verifyRunMaterializeToken: token => token === 'run-token',
    });
    const run = (event: 'start' | 'settled', runId: string) => app.inject({
      method: 'POST', url: '/execution-run/admission', headers: { 'x-happier-daemon-token': 'run-token' },
      payload: { event, runId, runnerPid: process.pid, sessionId: null, ...(event === 'start' ? { poolWorkerStart: placement } : {}) },
    });
    try {
      expect(startingWorkers.begin('session:lead-a', placement)).toEqual({ admitted: true });
      expect((await run('start', 'run:lead-b')).json()).toEqual({
        admitted: false, wait: { kind: 'waiting_for_capacity', poolId: placement.poolId,
          blockers: [{ machineId: 'machine-local', reason: 'session_target_reached' }] },
      });
      const reportTurn = (firstWorkerTurnBy: number) => app.inject({
        method: 'POST', url: '/session-activity-changed', headers: { 'x-happier-daemon-token': 'test-token' },
        payload: { sessionId: session.happySessionId, firstWorkerTurnBy },
      });
      expect((await reportTurn(44_002)).statusCode).toBe(200);
      expect((await run('start', 'run:lead-b')).json()).toMatchObject({ admitted: false });
      expect((await reportTurn(session.pid)).statusCode).toBe(200);
      expect((await run('start', 'run:lead-b')).json()).toEqual({ admitted: true });
      expect((await run('start', 'run:lead-b')).json()).toEqual({ admitted: true });
      expect((await run('start', 'run:lead-c')).json()).toMatchObject({ admitted: false });
      expect((await run('settled', 'run:lead-b')).json()).toEqual({ admitted: true });
      expect((await run('start', 'run:lead-c')).json()).toEqual({ admitted: true });
    } finally { await app.close(); }
  });

  it.each(['before', 'during'] as const)('preserves another temporary drain acquired %s incomplete stop cleanup', async (ordering) => {
    const admissionDrain = createDaemonAdmissionDrain();
    let releaseOtherDrain = () => {};
    if (ordering === 'before') releaseOtherDrain = admissionDrain.beginTemporaryDrain();
    const tracked = new Map<SessionTrackingKey, TrackedSession>([[legacyPidSessionTrackingKey(44_001),
      { trackingKey: legacyPidSessionTrackingKey(44_001), pid: 44_001, startedBy: 'daemon', happySessionId: 'pending-stop' }]]);
    const stopSession = createStopSession({ trackedSessionsByKey: tracked,
      // Unreadable topology is the filesystem boundary. Real Stop refuses before any native signal.
      readHostAttachmentState: async () => {
        if (ordering === 'during') releaseOtherDrain = admissionDrain.beginTemporaryDrain();
        return { status: 'unreadable', reason: 'io_error' };
      } });
    const app = createDaemonControlApp({
      getChildren: () => [...tracked.values()],
      stopSession: sessionId => stopSession(sessionId),
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'unexpected-start' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      controlToken: 'test-token', machineId: 'machine-local', admissionDrain,
      verifyRunMaterializeToken: token => token === 'run-token',
    });
    try {
      await app.ready();
      const stopped = await app.inject({ method: 'POST', url: '/stop',
        headers: { 'x-happier-daemon-token': 'test-token' }, payload: { stopSessions: true } });
      expect(stopped.json()).toEqual({
        status: 'session_cleanup_incomplete',
        sessionResults: [{ sessionId: 'pending-stop', result: { status: 'incomplete', reason: 'missing_topology_proof' } }],
      });
      expect(admissionDrain.isQuiescing()).toBe(true);
      expect((await app.inject({ method: 'POST', url: '/execution-run/admission',
        headers: { 'x-happier-daemon-token': 'run-token' }, payload: {} })).json())
        .toEqual({ admitted: false, reason: 'daemon_draining' });
      const spawn = app.inject({ method: 'POST', url: '/spawn-session',
        headers: { 'x-happier-daemon-token': 'test-token' }, payload: { directory: '/repo' } }).then(response => response.json());
      expect(admissionDrain.isFinalShutdown()).toBe(false);
      releaseOtherDrain();
      expect(await spawn).toMatchObject({ success: true, sessionId: 'unexpected-start' });
      expect((await app.inject({ method: 'POST', url: '/execution-run/admission',
        headers: { 'x-happier-daemon-token': 'run-token' }, payload: {} })).json()).toEqual({ admitted: true });
    } finally { await app.close(); }
  });
  it('reopens the same control ingress after a temporary drain without final teardown', async () => {
    const admissionDrain = createDaemonAdmissionDrain();
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(44_001), pid: 44_001, startedBy: 'daemon', happySessionId: 'happy-test-123', activeTurnId: 'turn-test' };
    const app = createDaemonControlApp({
      getChildren: () => [],
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'happy-test-123' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      controlToken: 'test-token',
      machineId: 'machine-local',
      admissionDrain,
      verifyRunMaterializeToken: (token) => token === 'run-token',
      handleConnectedServiceTurnLifecycle: async (request) => {
        if (request.event === 'admit_recovery_continuation' || request.event === 'foreground_stop_requested'
          || request.event === 'foreground_stop_settled') {
          throw new Error(`Unexpected turn lifecycle event: ${request.event}`);
        }
        return {
          status: 'continue',
          turnCustody: await applyTrackedSessionTurnLifecycle({ trackedSessions: [tracked], ...request, event: request.event,
            // Marker persistence is the filesystem boundary; turn custody stays real.
            updateSessionMarkerActiveTurn: async () => true }),
        };
      },
    });
    const spawnReachedControl = createDeferred();
    app.addHook('preHandler', async (request) => {
      if (request.url === '/spawn-session') spawnReachedControl.resolve();
    });
    try {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP control listener');
      const clientOptions = { target: { pid: process.pid, httpPort: address.port, controlToken: 'test-token' } };
      const spawn = () => app.inject({ method: 'POST', url: '/spawn-session',
        headers: { 'x-happier-daemon-token': 'test-token' }, payload: { directory: '/repo' } });
      const runAdmission = () => app.inject({ method: 'POST', url: '/execution-run/admission',
        headers: { 'x-happier-daemon-token': 'run-token' }, payload: {} });
      expect((await app.inject({ method: 'POST', url: '/execution-run/admission',
        headers: { 'x-happier-daemon-token': 'test-token' }, payload: {} })).statusCode).toBe(401);
      const releaseDrain = admissionDrain.beginTemporaryDrain();
      expect((await runAdmission()).json()).toEqual({ admitted: false, reason: 'daemon_draining' });
      expect((await app.inject({ method: 'POST', url: '/connected-service-turn-lifecycle',
        headers: { 'x-happier-daemon-token': 'test-token' },
        payload: { sessionId: 'happy-test-123', turnId: 'turn-test', event: 'assistant_message_end' } })).json())
        .toMatchObject({ ok: true, result: { status: 'continue', turnCustody: { status: 'recorded', activeTurnId: null } } });
      expect(tracked.activeTurnId).toBeUndefined();
      expect((await app.inject({ method: 'POST', url: '/connected-service-turn-lifecycle',
        headers: { 'x-happier-daemon-token': 'test-token' },
        payload: { sessionId: 'happy-test-123', turnId: 'turn-next', event: 'task_started' } })).json())
        .toMatchObject({ ok: true, result: { status: 'continue', turnCustody: { status: 'recorded', activeTurnId: 'turn-next' } } });
      expect(tracked.activeTurnId).toBe('turn-next');
      await expect(admitDaemonForegroundAgentRuntime(foregroundRequest, clientOptions))
        .rejects.toMatchObject({ code: 'daemon_draining' });
      await expect(releaseDaemonForegroundAgentRuntime({ v: 1, attemptId: 'attempt-1', sessionId: 'session-1' }, clientOptions))
        .rejects.toMatchObject({ code: 'daemon_draining' });
      expect(admissionDrain.isPublicationQuiescing()).toBe(false);
      let spawnSettled = false;
      const parked = spawn().then(response => { spawnSettled = true; return response.json(); });
      try {
        await spawnReachedControl.promise;
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(spawnSettled).toBe(false);
      } finally {
        releaseDrain();
      }
      expect((await runAdmission()).json()).toEqual({ admitted: true });
      expect(await parked).toMatchObject({ success: true, sessionId: 'happy-test-123' });
      admissionDrain.beginUnusedStopDrain();
      const refused = await spawn();
      expect(refused.statusCode).toBe(503);
      expect(refused.json()).toMatchObject({ errorCode: 'daemon_draining' });
      const failure = normalizeSpawnSessionNonceResolution({ ...refused.json<Record<string, unknown>>(), status: 'error', errorMessage: refused.json().error });
      expect(failure).toMatchObject({ status: 'error', errorCode: 'daemon_draining' });
      if (failure.status !== 'error') throw new Error('Expected typed spawn refusal');
      expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure(failure)))
        .toMatchObject({ code: 'spawn_failed', launchError: { code: 'daemon_draining' } });
      admissionDrain.resumeUnusedStop();
      admissionDrain.beginShutdown();
      releaseDrain();
      expect((await runAdmission()).json()).toEqual({ admitted: false, reason: 'daemon_shutting_down' });
      expect((await spawn()).json()).toMatchObject({ errorCode: 'daemon_shutting_down' });
      await expect(admitDaemonForegroundAgentRuntime(foregroundRequest, clientOptions))
        .rejects.toMatchObject({ code: 'daemon_shutting_down' });
    } finally { await app.close(); }
  });
  it.each(['temporary', 'unused-stop overlap', 'plugin handoff', 'final', 'legacy final'] as const)('rejects runtime producer routes with their %s drain cause', async (cause) => {
    const admissionDrain = createDaemonAdmissionDrain({ isPluginHandoffQuiescing: () => cause === 'plugin handoff' });
    const releaseDrain = cause === 'temporary' || cause === 'unused-stop overlap' ? admissionDrain.beginTemporaryDrain() : () => {};
    if (cause === 'unused-stop overlap') { admissionDrain.beginUnusedStopDrain(); releaseDrain(); }
    if (cause === 'final') admissionDrain.beginShutdown();
    const handleSessionConnectedServiceAuthSwitch = vi.fn(async () =>
      SessionConnectedServiceAuthSwitchReceiptSchema.parse({ ok: true, action: 'hot_applied' }));
    const handleSessionRunnerRestart = vi.fn(async () => ({
      ok: true as const,
      status: 'restarted' as const,
      sessionId: 'sess-1',
    }));
    const handleSessionRunnerRestartAll = vi.fn(async () => ({
      ok: true as const,
      mode: 'force_current_cli' as const,
      requestedCount: 0,
      restartedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      results: [],
    }));
    const handleConnectedServiceTurnLifecycle = vi.fn(async () => ({
      status: 'continue' as const,
      turnCustody: {
        status: 'recorded' as const,
        activeTurnId: null,
      },
    }));
    const localServicesInventory = {
      listenerInventory: {
        read: async () => null,
        observe: () => () => {},
      },
      readCurrentSnapshot: vi.fn(() => ({
        v: 1 as const,
        machineId: 'machine_local',
        generatedAt: 1_000,
        refreshState: 'idle' as const,
        entries: [],
        diagnostics: [],
      })),
      getSnapshot: vi.fn(),
      refreshSnapshot: vi.fn(async () => ({
        v: 1 as const,
        machineId: 'machine_local',
        generatedAt: 1_000,
        refreshState: 'idle' as const,
        entries: [],
        diagnostics: [],
      })),
      // The control server never watches; the double still satisfies the whole route contract.
      watchSnapshot: vi.fn(async () => ({ changed: false as const })),
      watchLauncherSnapshot: vi.fn(async () => ({ changed: false as const })),
      watchSessionProgramSummary: vi.fn(async () => ({ changed: false as const })),
      watcherCount: vi.fn(() => 0),
      patchLabel: vi.fn(async () => ({ ok: true as const })),
    };
    const localServicesActions = {
      execute: vi.fn(async () => ({
        v: 1 as const,
        requestId: 'local-action-1',
        action: 'copy_url' as const,
        status: 'succeeded' as const,
      })),
      // The control server never restarts a service in this fixture.
      prepareRestart: vi.fn(async () => { throw new Error('Unexpected local service restart'); }),
    };
    const simulatorPreview = {
      getSnapshot: vi.fn(),
      dispatchAction: vi.fn(async () => ({
        v: 1 as const,
        eventType: 'simulator.devices.list' as const,
        status: 'accepted' as const,
        diagnostics: [],
      })),
    };
    const sshTunnels = {
      ensureTunnel: vi.fn(async () => ({
        leaseId: 'lease-1',
        tunnelKey: 'ssh-tunnel:1',
        httpBaseUrl: 'http://127.0.0.1:49152',
        localPort: 49152,
        remoteHost: '127.0.0.1',
        remotePort: 8787,
        expiresAt: null,
        status: 'available' as const,
      })),
      listTunnels: vi.fn(async () => []),
      probeTunnel: vi.fn(),
      releaseTunnel: vi.fn(async () => undefined),
      stopTunnel: vi.fn(async () => undefined),
    };
    const spawnSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'happy-test-123' }));

    const app = createDaemonControlApp({
      getChildren: () => [],
      machineId: 'machine_local',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession,
      requestShutdown: () => {},
      admissionDrain: cause === 'legacy final' ? undefined : admissionDrain,
      isShuttingDown: () => cause === 'legacy final',
      onHappySessionWebhook: () => {},
      controlToken: 'test-token',
      handleSessionConnectedServiceAuthSwitch,
      handleSessionRunnerRestart,
      handleSessionRunnerRestartAll,
      handleConnectedServiceTurnLifecycle,
      localServicesInventory,
      localServicesActions,
      resolveSimulatorPreview: () => simulatorPreview,
      sshTunnels,
    });

    try {
      await app.ready();
      const headers = { 'x-happier-daemon-token': 'test-token' };
      const requests = [
        ...(cause === 'temporary' || cause === 'plugin handoff' ? [] : [
          { url: '/spawn-session', payload: {} },
          { url: '/continue-with-replay', payload: {} },
        ]),
        { url: FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH, payload: foregroundRequest },
        { url: FOREGROUND_AGENT_RUNTIME_RELEASE_PATH, payload: { v: 1, attemptId: 'attempt-1', sessionId: 'session-1' } },
        {
          url: '/connected-service-auth/session/switch',
          payload: {
            sessionId: 'sess-1',
            agentId: 'codex',
            bindings: {
              v: 1,
              bindingsByServiceId: {
                'openai-codex': { source: 'connected', profileId: 'primary' },
              },
            },
          },
        },
        {
          url: '/session-runners/restart',
          payload: {
            sessionId: 'sess-1',
            mode: 'if_stale',
            reason: 'daemon_restart_session_runners_command',
          },
        },
        {
          url: '/session-runners/restart-all',
          payload: {
            mode: 'force_current_cli',
            reason: 'daemon_restart_session_runners_command',
          },
        },
        {
          url: '/connected-service-turn-lifecycle',
          payload: {
            sessionId: 'sess-1',
            event: 'prompt_or_steer',
          },
        },
        {
          url: '/local-services/inventory/refresh',
          payload: {},
        },
        {
          url: '/local-services/inventory/labels/patch',
          payload: {
            inventoryId: 'entry-1',
            label: { text: 'Web app' },
            source: 'user',
          },
        },
        {
          url: '/local-services/actions/execute',
          payload: {
            requestId: 'local-action-1',
            target: {
              kind: 'managed_service',
              managedServiceId: 'plugin-a:web',
              machineId: 'machine_local',
            },
            action: 'copy_url',
          },
        },
        {
          url: '/devices/simulator/preview/action',
          payload: {
            protocolVersion: 1,
            machineId: 'machine_local',
            event: { type: 'simulator.devices.list' },
          },
        },
        {
          url: '/ssh-tunnels/ensure',
          payload: {
            ssh: { target: 'dev@example.test', auth: 'agent' },
            remoteHost: '127.0.0.1',
            remotePort: 8787,
            purpose: 'remote-host-access',
          },
        },
        {
          url: '/ssh-tunnels/release',
          payload: { leaseId: 'lease-1' },
        },
        {
          url: '/ssh-tunnels/stop',
          payload: { tunnelKey: 'ssh-tunnel:1' },
        },
      ] as const;

      for (const request of requests) {
        const response = await app.inject({
          method: 'POST',
          url: request.url,
          headers,
          payload: request.payload,
        });

        expect(response.statusCode, `${request.url}: ${response.body}`).toBe(503);
        expect(response.json()).toMatchObject({ errorCode: cause === 'final' || cause === 'legacy final' ? 'daemon_shutting_down' : 'daemon_draining' });
      }
    } finally {
      await app.close();
    }

    expect(handleSessionConnectedServiceAuthSwitch).not.toHaveBeenCalled();
    expect(spawnSession).not.toHaveBeenCalled();
    expect(handleSessionRunnerRestart).not.toHaveBeenCalled();
    expect(handleSessionRunnerRestartAll).not.toHaveBeenCalled();
    expect(handleConnectedServiceTurnLifecycle).not.toHaveBeenCalled();
    expect(localServicesInventory.refreshSnapshot).not.toHaveBeenCalled();
    expect(localServicesInventory.patchLabel).not.toHaveBeenCalled();
    expect(localServicesActions.execute).not.toHaveBeenCalled();
    expect(simulatorPreview.dispatchAction).not.toHaveBeenCalled();
    expect(sshTunnels.ensureTunnel).not.toHaveBeenCalled();
    expect(sshTunnels.releaseTunnel).not.toHaveBeenCalled();
    expect(sshTunnels.stopTunnel).not.toHaveBeenCalled();
  });
});
