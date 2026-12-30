import { describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readProcessRunState } from '../processRunState';
import { readProcessIdentityByPid } from '../processIdentity';
import { hashProcessCommand } from '../sessionRegistry';
import { adoptTrackedSessionRunnerIdentity } from './sessionReportCorrelation';
import { createStopSession } from './stopSession';
import { waitForExistingSessionExitIfStopRequested } from './waitForExistingSessionExitIfStopRequested';
import { waitForTrackedRunnerProcessesExit } from './waitForTrackedRunnerProcessesExit';
import type { TrackedSession } from '../types';
import { createSessionProcessActionLifecycle } from './sessionProcessActionLifecycle';
import { createSessionRunnerRespawnManager } from '../processSupervision/sessionRunnerRespawn';
import { createSessionStopOperationBarrier } from './sessionStopOperationBarrier';
import { createOnChildExited } from './onChildExited';
import { logger } from '@/ui/logger';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { LegacyHostSessionSystemRecord } from '@happier-dev/protocol';
import { createSessionSystemRecordPayloadService } from '@/session/systemRecords/sessionSystemRecordPayloadService';
import { createGuardSessionRunnerStop } from '../guard/actuators/sessionRunnerStop';
import { createGuardSessionStopReceipt } from '../guard/sessionStopReceipt';

describe.skipIf(process.platform !== 'linux')('Stop exit confirmation', () => {
  it('stops the reported runner and settles its launcher-keyed custody while the launcher is still alive', async () => {
    const idle = "process.send('ready'); setInterval(() => {}, 1000)";
    const launcher = spawn(process.execPath, ['-e', idle], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const runner = spawn(process.execPath, ['-e', idle, '--', '@happier-dev/cli', '--started-by', 'daemon'],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = [once(launcher, 'exit'), once(runner, 'exit')];
    try {
      await Promise.all([once(launcher, 'message'), once(runner, 'message')]);
      const launcherPid = launcher.pid!;
      const runnerPid = runner.pid!;
      const identity = await readProcessIdentityByPid(runnerPid);
      if (!identity?.command || identity.processStartTimeMs === undefined) throw new Error('fixture native identity unavailable');
      const sessionId = `PID-${launcherPid}`;
      const trackingKey = legacyPidSessionTrackingKey(launcherPid);
      const session: TrackedSession = { trackingKey, pid: launcherPid, startedBy: 'daemon', childProcess: launcher, happySessionId: sessionId };
      adoptTrackedSessionRunnerIdentity(session, { pid: runnerPid, processStartTimeMs: identity.processStartTimeMs,
        processCommandHash: hashProcessCommand(identity.command) });
      const tracked = new Map([[trackingKey, session]]);
      const onExitObserved = createOnChildExited({
        trackedSessionsByKey: tracked, spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
        getApiMachineForSessions: () => null,
        removeSessionMarkerFn: async () => {},
      });
      const stop = createStopSession({
        trackedSessionsByKey: tracked,
        readHostAttachmentState: async () => ({ status: 'absent' }),
        waitForTrackedRunnersExit: async () => {
          await waitForExistingSessionExitIfStopRequested({
            sessionId, trackedSessionsByKey: tracked, timeoutMs: 1_000, pollIntervalMs: 10, onExitObserved,
          });
          return !tracked.has(trackingKey);
        },
      });
      await expect(stop(sessionId)).resolves.toEqual({ status: 'stopped' });
      await exited[1];
      expect(await readProcessRunState(runnerPid)).toBe('dead');
      expect(await readProcessRunState(launcherPid)).toBe('servable');
      expect(tracked.size).toBe(0);
    } finally {
      for (const child of [launcher, runner]) {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
      await Promise.all(exited);
    }
  });

  it.each([true, false])('distinguishes pending PID cleanup from requester retirement only for explicit Stop (%s)', async explicitStop => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await once(child, 'spawn');
    const pid = child.pid!;
    await once(child, 'exit');
    const sessionId = `PID-${pid}`;
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'terminal', happySessionId: sessionId,
      processCommand: 'private-launch-credential', ...(explicitStop ? { stopRequestedAtMs: Date.now() } : {}) };
    const sessions = new Map([[tracked.trackingKey, tracked]]);
    let beginCleanup!: () => void;
    let releaseCleanup!: () => void;
    const cleanupStarted = new Promise<void>(resolve => { beginCleanup = resolve; });
    const cleanupPending = new Promise<void>(resolve => { releaseCleanup = resolve; });
    // Attach persistence is the OS boundary; the exit and resource owners stay real.
    const onExit = createOnChildExited({ trackedSessionsByKey: sessions,
      spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map([[tracked.trackingKey, async () => {
        beginCleanup(); await cleanupPending;
      }]]), getApiMachineForSessions: () => null, removeSessionMarkerFn: async () => {} });
    const diagnostic = vi.spyOn(logger, 'infoFile');
    const phases = () => diagnostic.mock.calls.flatMap(([event, data]) => {
      if (event !== '[DAEMON STOP] Runner exit phase started' && event !== '[DAEMON STOP] Runner exit phase settled') return [];
      return [{ event, data }];
    });
    const exiting = onExit(pid, { reason: 'process-exited', code: 0, signal: null });
    try {
      await cleanupStarted;
      expect(phases()).toEqual(explicitStop ? [{ event: '[DAEMON STOP] Runner exit phase started',
        data: { sessionId, pid, phase: 'pid_resources' } }] : []);
      expect(sessions.get(tracked.trackingKey)).toBe(tracked);
      releaseCleanup();
      await exiting;
      expect(phases()).toEqual(explicitStop ? ['pid_resources', 'requester_release'].flatMap(phase => [
        { event: '[DAEMON STOP] Runner exit phase started', data: { sessionId, pid, phase } },
        { event: '[DAEMON STOP] Runner exit phase settled', data: { sessionId, pid, phase, elapsedMs: expect.any(Number) } },
      ]) : []);
      expect(sessions.size).toBe(0);
    } finally {
      releaseCleanup();
      await exiting;
      diagnostic.mockRestore();
    }
  });

  it('returns the original Stop result after dead-runner retirement exceeds the physical-exit grace', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await once(child, 'spawn');
    const pid = child.pid!;
    await once(child, 'exit');
    const sessionId = `PID-${pid}`;
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'terminal', happySessionId: sessionId };
    const sessions = new Map([[tracked.trackingKey, tracked]]);
    let beginRetirement!: () => void;
    let releaseRetirement!: () => void;
    const retiring = new Promise<void>(resolve => { beginRetirement = resolve; });
    const retired = new Promise<void>(resolve => { releaseRetirement = resolve; });
    const onChildExited = createOnChildExited({ trackedSessionsByKey: sessions,
      spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      // Marker persistence is the genuine system boundary held unavailable here.
      removeSessionMarkerFn: async () => { beginRetirement(); await retired; },
    });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const stop = createStopSession({ trackedSessionsByKey: sessions,
      readHostAttachmentState: async () => ({ status: 'absent' }),
      areTrackedRunnersExited: async ({ runners }) => await waitForTrackedRunnerProcessesExit({
        runners, timeoutMs: 0, pollIntervalMs: 0,
      }),
      waitForTrackedRunnersExit: async ({ runners }) => await waitForTrackedRunnerProcessesExit({
        runners, timeoutMs: 1_000, pollIntervalMs: 0, onExitObserved: onChildExited,
      }),
    });
    let settled = false;
    const stopping = stop(sessionId).then(result => { settled = true; return result; });
    try {
      await retiring;
      await vi.advanceTimersByTimeAsync(1_000);
      // stop-runner-exit-latency-1028 brief Task 2: required retirement must
      // settle this caller, rather than expire under a competing phase cutoff.
      expect(settled, 'Physical-exit grace must not time out proven-dead retirement').toBe(false);
      expect(sessions.get(tracked.trackingKey)).toBe(tracked);
      releaseRetirement();
      expect(await stopping).toEqual({ status: 'stopped' });
    } finally {
      releaseRetirement();
      await stopping;
      await onChildExited(pid, { reason: 'process-missing', code: null, signal: null });
      vi.useRealTimers();
    }
    expect(sessions.size).toBe(0);
  });

  it('publishes the existing stopping fact before the first native signal', async () => {
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 100)); process.send('ready'); setInterval(() => {}, 1000)"],
      { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    await once(child, 'message');
    const pid = child.pid!;
    const identity = await readProcessIdentityByPid(pid);
    if (!identity || identity.processStartTimeMs === undefined) throw new Error('fixture native identity unavailable');
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon', happySessionId: 'native-first-signal',
      processStartTimeMs: identity.processStartTimeMs, childProcess: child,
      vendorResumeId: 'native-resume', spawnOptions: { directory: '/fixture' } };
    const sessions = new Map([[tracked.trackingKey, tracked]]);
    let timestampAtSignal: number | undefined;
    let intentPreparedAtSignal = false;
    let intentPrepared = false;
    const diagnostic = vi.spyOn(logger, 'infoFile');
    const originalKill = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((targetPid, signal) => {
      if (targetPid === pid && signal === 'SIGTERM') {
        timestampAtSignal = tracked.stopRequestedAtMs;
        intentPreparedAtSignal = intentPrepared;
      }
      return originalKill(targetPid, signal);
    });
    try {
      const stop = createStopSession({ trackedSessionsByKey: sessions,
        readHostAttachmentState: async () => ({ status: 'absent' }),
        waitForTrackedRunnersExit: async () => { await exited; return true; } });
      const respawn = createSessionRunnerRespawnManager({ enabled: true, maxRestarts: 2, baseDelayMs: 0,
        maxDelayMs: 0, jitterMs: 0, random: () => 0, isSessionAlreadyRunning: () => false,
        spawnSession: async () => { throw new Error('Intentional Process Stop must not respawn'); },
        logDebug: () => {}, logWarn: () => {} });
      const lifecycle = createSessionProcessActionLifecycle({ trackedSessionsByKey: sessions,
        markStopRequested: respawn.markStopRequested,
        registerPhysicalStopEffect: createSessionStopOperationBarrier().registerPhysicalStopEffect,
        prepareStopIntent: async () => { intentPrepared = true; }, endWaitingStart: async () => {}, stopSession: stop });
      await expect(lifecycle.stopExactSession({ sessionId: tracked.happySessionId!, pid,
        start: { startTimeMs: identity.processStartTimeMs }, actionContext: { surface: 'cli', authority: 'present_user',
          actionCaller: { kind: 'host' }, defaultSessionId: 'not-the-caller' } })).resolves.toEqual({ status: 'stopped' });
      expect(diagnostic.mock.calls).toContainEqual(['[DAEMON STOP] Physical Stop phase started', expect.objectContaining({
        phase: 'signal_request', requestTransport: 'process_action', requestSource: { surface: 'cli', callerKind: 'host' },
      })]);
      expect(timestampAtSignal).toEqual(expect.any(Number));
      expect(intentPreparedAtSignal).toBe(true);
      expect(respawn.handleUnexpectedExit(tracked, { reason: 'process-exited', code: null, signal: 'SIGTERM' })).toBe('ignored');
    } finally {
      diagnostic.mockRestore();
      kill.mockRestore();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  });

  it('keeps Guard’s failed receipt when a later explicit Stop ends the live runner', async () => {
    const child = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)", '--',
      '@happier-dev/cli', '--started-by', 'daemon'], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    try {
      await once(child, 'message');
      const pid = child.pid!;
      const identity = await readProcessIdentityByPid(pid);
      if (identity?.processStartTimeMs === undefined) throw new Error('Owned child identity unavailable');
      const sessionId = `PID-${pid}`;
      const at = 1000;
      let content: LegacyHostSessionSystemRecord['content'] = { t: 'plain', v: {
        v: 1, at, rule: 'idle_sessions', status: 'requested',
      } };
      const records = createSessionSystemRecordPayloadService({
        sessionId,
        getStoredContentEncryptionContext: () => ({ mode: 'plain' }),
        fetchSessionSystemRecord: async ({ namespace, localId }) => ({
          id: 'record', sessionId, namespace, localId, kind: 'session_stop.v1', content,
          createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString(),
        }),
        upsertSessionSystemRecord: async record => { content = record.content; },
      });
      const receipt = createGuardSessionStopReceipt({ at, withAccess: settle => settle({ records }) });
      const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon',
        happySessionId: sessionId, processStartTimeMs: identity.processStartTimeMs, childProcess: child, guardStopReceipt: receipt };
      const sessions = new Map([[tracked.trackingKey, tracked]]);
      const onChildExited = createOnChildExited({ trackedSessionsByKey: sessions, spawnResourceCleanupByKey: new Map(),
        sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => null, removeSessionMarkerFn: async () => {} });
      const stopSession = createStopSession({
        trackedSessionsByKey: sessions, readHostAttachmentState: async () => ({ status: 'absent' }),
        waitForTrackedRunnersExit: async () => {
          await exited;
          await onChildExited(pid, { reason: 'process-exited', code: child.exitCode, signal: child.signalCode });
          return !sessions.has(tracked.trackingKey);
        },
      });
      const guardStop = createGuardSessionRunnerStop({ stopSession,
        withAccess: async () => { throw new Error('A failed Guard Stop must not send a waiting-input activation'); } });
      const originalKill = process.kill.bind(process);
      const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
        if (target === pid && signal === 'SIGTERM') throw Object.assign(new Error('Native signal refused'), { code: 'EPERM' });
        return originalKill(target, signal);
      });
      try {
        expect(await guardStop(sessionId, tracked, new AbortController().signal)).toBe(false);
      } finally {
        kill.mockRestore();
      }
      expect(await readProcessRunState(pid)).toBe('servable');
      // Record the failed outcome that the Guard actuator publishes after its native Stop returns.
      await receipt.settle('failed');
      expect(content).toMatchObject({ t: 'plain', v: { status: 'failed' } });

      expect(await stopSession(sessionId, { stopIntent: 'explicit_stop' })).toEqual({ status: 'stopped' });
      expect(await readProcessRunState(pid)).toBe('dead');
      expect(content).toMatchObject({ t: 'plain', v: { status: 'failed' } });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  });

  it('confirms runner death during guarded escalation without signaling an unverified PID', async () => {
    // The owned child ignores graceful Stop and exits when escalation claims its exact runner.
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000)"],
      { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    await once(child, 'message');
    const pid = child.pid!;
    const identity = await readProcessIdentityByPid(pid);
    if (!identity) throw new Error('owned child identity was not observable');
    const tracked = new Map([[legacyPidSessionTrackingKey(pid), { trackingKey: legacyPidSessionTrackingKey(pid), pid, startedBy: 'daemon' as const, happySessionId: 'exit-during-safety', childProcess: child,
      processStartTimeMs: identity.processStartTimeMs }]]);
    const observeExit = async ({ runners }: Pick<Parameters<typeof waitForTrackedRunnerProcessesExit>[0], 'runners'>) => {
      return await waitForTrackedRunnerProcessesExit({
        runners, timeoutMs: 0, pollIntervalMs: 0,
        onExitObserved: (runnerPid) => { tracked.delete(legacyPidSessionTrackingKey(runnerPid)); },
      });
    };
    let authorityClaims = 0;
    const originalKill = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((targetPid, signal) =>
      originalKill(targetPid, signal));
    try {
      const stop = createStopSession({
        trackedSessionsByKey: tracked,
        readHostAttachmentState: async () => ({ status: 'absent' }),
        areTrackedRunnersExited: observeExit,
        waitForTrackedRunnersExit: observeExit,
      });
      await expect(stop('exit-during-safety', {
        beforeSignalExactTrackedRunner: async () => {
          authorityClaims++;
          if (authorityClaims === 2) {
            child.kill('SIGKILL');
            await exited;
          }
        },
      })).resolves.toEqual({ status: 'stopped' });
      expect(authorityClaims).toBe(2);
      expect(kill).not.toHaveBeenCalledWith(pid, 'SIGKILL');
      expect(kill).not.toHaveBeenCalledWith(-pid, 'SIGKILL');
      expect(tracked.size).toBe(0);
      expect(await readProcessRunState(pid)).toBe('dead');
    } finally {
      kill.mockRestore();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  });
});
