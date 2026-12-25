import { clearInterval as clearNodeInterval, setInterval as setNodeInterval } from 'node:timers';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    readFileSync: vi.fn(() => JSON.stringify({ version: '1.0.0' }) as any),
  };
});

vi.mock('@/persistence', () => ({
  readDaemonState: vi.fn(),
  writeDaemonState: vi.fn(),
}));

vi.mock('../sessionRegistry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../sessionRegistry')>();
  return {
    ...actual,
    removeSessionMarker: vi.fn(async () => {}),
    removeSessionMarkerIfOwned: vi.fn(async () => true),
    promoteSessionMarkerPid: vi.fn(async () => {}),
  };
});

import { configuration } from '@/configuration';
import { readDaemonState, writeDaemonState } from '@/persistence';
import type { TrackedSession } from '../types';
import { SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { armSessionWebhookStartupCustody, waitForSessionWebhook } from '../spawn/waitForSessionWebhook';
import { completeStartupCancellationCleanup } from '../spawn/startupLaunchCancellation';
import { waitForVisibleConsoleSessionWebhook } from '../sessions/visibleConsoleSpawnWaiter';
import { createOnChildExited } from '../sessions/onChildExited';
import { createOnHappySessionWebhook } from '../sessions/onHappySessionWebhook';
import { hostedSessionFixture } from '../testkit/hostedSession.testkit';
import { serializeWindowsCommandLine } from '../platform/windows/windowsCommandLine';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import {
  hashProcessCommand,
  removeSessionMarkerIfOwned,
} from '../sessionRegistry';

function createInactiveInterval(): NodeJS.Timeout {
  const interval = setNodeInterval(() => undefined);
  clearNodeInterval(interval);
  return interval;
}

describe('startDaemonHeartbeatLoop process-missing delegation', () => {
  beforeEach(() => {
    process.env.HAPPIER_DAEMON_HEARTBEAT_INTERVAL = '1';
    vi.useFakeTimers();
  });

  afterEach(() => {
    delete process.env.HAPPIER_DAEMON_HEARTBEAT_INTERVAL;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ['heartbeat', 'canonical_report'], ['heartbeat', 'terminal_failure'],
    ['visible_console', 'canonical_report'], ['visible_console', 'terminal_failure'],
  ] as const)('retains pending Windows startup after %s observes dispatcher exit until %s owns completion', async (observer, outcome) => {
    const hostPid = 682001;
    const runnerPid = 682002;
    const executablePath = 'C:\\Happier\\happier.exe';
    const correlation = 'ab'.repeat(16);
    const argv = ['codex', '--happy-terminal-launch-correlation', correlation];
    const command = serializeWindowsCommandLine([executablePath, ...argv]);
    const terminal = { mode: 'windows_terminal' as const, requested: 'windows_terminal' as const, windows: { host: 'windows_terminal' as const, pid: hostPid, windowId: 'happier-test', title: 'Happier test' } };
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(hostPid), pid: hostPid, startedBy: 'daemon', happySessionId: 'PID-' + hostPid,
      windowsTerminalLaunchCustody: { executablePath, argv, correlation }, hostedTerminal: terminal, acceptedSpawnMarkerGate: Promise.resolve(true),
    };
    const sessions = new Map([[tracked.trackingKey, tracked]]);
    const awaiters = new Map<SessionTrackingKey, (session: TrackedSession) => void>();
    let tick: (() => Promise<void>) | undefined;
    // Clock adapter captures one observation without running a real interval.
    vi.spyOn(global, 'setInterval').mockImplementation((handler) => {
      tick = async () => { await handler(); };
      return createInactiveInterval();
    });
    const completion = observer === 'visible_console'
      ? waitForVisibleConsoleSessionWebhook({
        trackingKey: tracked.trackingKey, pid: hostPid, pollMs: 1000, trackedSessionsByKey: sessions, spawnAwaiterByKey: awaiters,
        spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
        onChildExited: (pid, exit) => onChildExited(pid, exit),
      })
      : waitForSessionWebhook({
      trackingKey: tracked.trackingKey, pid: hostPid, trackedSessionsByKey: sessions, spawnAwaiterByKey: awaiters,
      spawnResultResolverByKey: new Map(), spawnWebhookTimeoutByKey: new Map(),
      timeoutMs: 10_000, timeoutErrorMessage: 'test startup timeout',
    });
    armSessionWebhookStartupCustody(tracked, completion, Promise.resolve());
    const originalKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === hostPid && signal === 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      return originalKill(pid, signal);
    });
    const spawnResourceCleanupByKey = new Map();
    const sessionAttachCleanupByKey = new Map();
    const onChildExited = createOnChildExited({
      trackedSessionsByKey: sessions, spawnResourceCleanupByKey,
      sessionAttachCleanupByKey, getApiMachineForSessions: () => null,
    });
    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    if (observer === 'heartbeat') startDaemonHeartbeatLoop({
      trackedSessionsByKey: sessions, spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(), getApiMachineForSessions: () => null, onChildExited,
      fileState: { pid: process.pid, httpPort: 8765, startedAt: Date.now(), startedWithCliVersion: '1.0.0', daemonLogPath: '/tmp/daemon.log' },
      currentCliVersion: '1.0.0',
    });
    try {
      if (!tick) throw new Error('Heartbeat timer missing');
      if (observer === 'heartbeat') await onChildExited(hostPid, { reason: 'process-missing', code: null, signal: null });
      await tick();
      for (let turn = 0; turn < 8; turn++) await Promise.resolve();
      expect(completion.isPending()).toBe(true);
      expect(sessions.get(tracked.trackingKey)).toBe(tracked);
      expect(tracked.reportMarkerCustody?.retiring).not.toBe(true);
      if (outcome === 'terminal_failure') {
        const missingObservation = onChildExited(hostPid, { reason: 'process-missing', code: null, signal: null });
        completion.settleFailure({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK, errorMessage: 'canonical cancellation' });
        const cleanup = completeStartupCancellationCleanup({ trackedSession: tracked, trackedSessionsByKey: sessions, onChildExited });
        await missingObservation;
        await completion;
        await expect(cleanup).resolves.toMatchObject({ status: 'stopped' });
        expect(sessions.has(tracked.trackingKey)).toBe(false);
      } else {
        const identity = { pid: runnerPid, processStartTimeMs: 2_000, command, executablePath };
        const report = createOnHappySessionWebhook({
          trackedSessionsByKey: sessions, spawnAwaiterByKey: awaiters,
          getParentPidFn: () => null, findHappyProcessByPidFn: async () => null,
          readProcessIdentityByPidFn: async () => identity,
          readAllWindowsProcessFactsFn: async () => new Map([[runnerPid, identity]]),
          writeSessionMarkerFn: async () => {},
          listSessionMarkersFn: async () => [], // Persistent marker census; this isolated startup has no earlier provider receipt.
          readCredentialsFn: async () => null, // Persistent credential boundary; no credential required for this startup.
          // Filesystem boundary returns the exact marker ownership committed by promotion.
          promoteSessionMarkerFn: async () => ({
            sourceMarkerOwnership: { happySessionId: 'PID-' + hostPid },
            targetMarkerOwnership: { happySessionId: 'PID-' + runnerPid, processStartTimeMs: 2_000, processCommandHash: hashProcessCommand(command) },
            targetProcessCommand: command,
          }),
        });
        await report('sess-after-windows-dispatcher', createTestMetadata({ happyHomeDir: configuration.happyHomeDir, hostPid: runnerPid, startedBy: 'daemon', terminal }));
        await expect(completion).resolves.toMatchObject({ type: 'success', sessionId: 'sess-after-windows-dispatcher' });
        // Custody stays under the Session's key across wrapper->runner promotion.
        expect(sessions.get(tracked.trackingKey)).toBe(tracked);
        expect(tracked.pid).toBe(runnerPid);
        expect(awaiters.has(tracked.trackingKey)).toBe(false);
      }
    } finally {
      completion.settleFailure({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.CHILD_EXITED_BEFORE_WEBHOOK, errorMessage: 'test cleanup' });
    }
  });

  it('delegates missing pids to onChildExited when provided', async () => {
    vi.mocked(readDaemonState).mockResolvedValue({
      pid: process.pid,
      httpPort: 4001,
      startedAt: Date.now(),
      startedWithCliVersion: '1.0.0',
      lastHeartbeatAt: Date.now(),
    });

    const setIntervalSpy = vi.spyOn(global, 'setInterval').mockImplementation(((handler: (...args: any[]) => any) => {
      (globalThis as any).__tick = handler;
      return 1 as any;
    }) as any);

    const pid = 111111;
    const trackedSessionsByKey = new Map<SessionTrackingKey, any>([[legacyPidSessionTrackingKey(pid), { trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: 'sess-1' }]]);

    const originalKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation(((targetPid: number, signal?: any) => {
      if (targetPid === pid && signal === 0) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      }
      return originalKill(targetPid, signal as any);
    }) as any);

    const onChildExitedMock = vi.fn();
    const onChildExited = (targetPid: number, exit: any) => {
      onChildExitedMock(targetPid, exit);
      trackedSessionsByKey.delete(legacyPidSessionTrackingKey(targetPid));
    };

    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    startDaemonHeartbeatLoop({
      trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      onChildExited,
      fileState: {
        pid: process.pid,
        httpPort: 8765,
        startedAt: Date.now(),
        startedWithCliVersion: '1.0.0',
        daemonLogPath: '/tmp/daemon.log',
      },
      currentCliVersion: '1.0.0',
    });

    expect(setIntervalSpy).toHaveBeenCalled();
    const tick: (() => Promise<void>) | undefined = (globalThis as any).__tick;
    expect(tick).toBeTypeOf('function');

    await tick!();

    expect(onChildExitedMock).toHaveBeenCalledTimes(1);
    expect(onChildExitedMock).toHaveBeenCalledWith(pid, expect.objectContaining({ reason: 'process-missing' }));
    expect(trackedSessionsByKey.has(legacyPidSessionTrackingKey(pid))).toBe(false);
  });

  it('prunes an adopted runner once the process table reports a zombie', async () => {
    const pid = 111116;
    const tracked = { trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: 'sess-adopted-zombie', startedBy: 'terminal' as const };
    const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>([[tracked.trackingKey, tracked]]);
    let tick: (() => Promise<void>) | undefined;
    vi.spyOn(global, 'setInterval').mockImplementation((handler) => {
      tick = async () => { await handler(); };
      return createInactiveInterval();
    });
    vi.spyOn(process, 'kill').mockImplementation(((targetPid: number, signal?: NodeJS.Signals | number) => {
      if (targetPid === pid && signal === 0) return true;
      throw new Error(`unexpected process signal ${String(signal)} for ${targetPid}`);
    }) as typeof process.kill);
    const onChildExited = vi.fn(async (targetPid: number) => {
      trackedSessionsByKey.delete(legacyPidSessionTrackingKey(targetPid));
    });
    const readProcessRunStateFn = vi.fn(async () => 'zombie' as const);

    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    startDaemonHeartbeatLoop({
      trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      onChildExited,
      pidSafetyDependencies: { readProcessRunStateFn },
      fileState: {
        pid: process.pid,
        httpPort: 8765,
        startedAt: Date.now(),
        startedWithCliVersion: '1.0.0',
        daemonLogPath: '/tmp/daemon.log',
      },
      currentCliVersion: '1.0.0',
    });

    expect(tick).toBeTypeOf('function');
    await tick!();

    expect(readProcessRunStateFn).toHaveBeenCalledWith(pid);
    expect(onChildExited).toHaveBeenCalledOnce();
    expect(onChildExited).toHaveBeenCalledWith(
      pid,
      expect.objectContaining({ reason: 'process-missing' }),
    );
    expect(trackedSessionsByKey.has(legacyPidSessionTrackingKey(pid))).toBe(false);
  });

  it('finishes a Session that ended in a shared process while the Home was away, and leaves its neighbour alone', async () => {
    const pid = 111117;
    const child = { pid, exitCode: null, signalCode: null } as TrackedSession['childProcess'];
    const reportedExit = { reason: 'process-exited' as const, code: 0, signal: null };
    const reportHostMissing = vi.fn();
    const hostedSession = (ended: boolean) => ({ ...hostedSessionFixture({ hasReportedCommandEnd: () => ended }),
      reportHostMissing, readReportedExit: () => ended ? reportedExit : undefined });
    const ended: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(1), pid, happySessionId: 'sess-asleep',
      startedBy: 'daemon', childProcess: child, stopRequestedAtMs: 1, hostedSession: hostedSession(true) };
    const running: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(2), pid, happySessionId: 'sess-awake',
      startedBy: 'daemon', childProcess: child, hostedSession: hostedSession(false) };
    const trackedSessionsByKey = new Map([[ended.trackingKey, ended], [running.trackingKey, running]]);
    let tick: (() => Promise<void>) | undefined;
    vi.spyOn(global, 'setInterval').mockImplementation((handler) => {
      tick = async () => { await handler(); };
      return createInactiveInterval();
    });
    vi.spyOn(process, 'kill').mockImplementation(() => true);
    const onChildExited = vi.fn(async (_pid: number, exit: Readonly<{ trackingKey?: SessionTrackingKey }>) => {
      trackedSessionsByKey.delete(exit.trackingKey ?? ended.trackingKey);
    });
    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    startDaemonHeartbeatLoop({
      trackedSessionsByKey, spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null, onChildExited,
      fileState: { pid: process.pid, httpPort: 8765, startedAt: Date.now(), startedWithCliVersion: '1.0.0', daemonLogPath: '/tmp/daemon.log' },
      currentCliVersion: '1.0.0',
    });
    await tick!();

    expect(onChildExited).toHaveBeenCalledExactlyOnceWith(pid, reportedExit);
    expect([...trackedSessionsByKey.values()]).toEqual([running]);
    // The process lives on: saying it is gone would end the neighbour too.
    expect(reportHostMissing).not.toHaveBeenCalled();
  });

  it('keeps a held child even when liveness probing fails, but prunes a reused PID exactly once', async () => {
    vi.mocked(readDaemonState).mockResolvedValue({
      pid: process.pid,
      httpPort: 4001,
      startedAt: Date.now(),
      startedWithCliVersion: '1.0.0',
      lastHeartbeatAt: Date.now(),
    });

    const setIntervalSpy = vi.spyOn(global, 'setInterval').mockImplementation(((handler: (...args: any[]) => any) => {
      (globalThis as any).__tick = handler;
      return 1 as any;
    }) as any);

    const samePid = 111112;
    const reusedPid = 111113;
    const heldPid = 111115;
    const sameCommand = [
      '/usr/local/bin/node',
      '--preserve-symlinks',
      '--preserve-symlinks-main',
      '--import',
      '/repo/node_modules/tsx/dist/esm/index.mjs',
      '--no-warnings',
      '--no-deprecation',
      '/repo/.project/tmp/cli-source-snapshot-source-51405-1785848300000-1/src/index.ts',
      'pi',
      '--happy-starting-mode',
      'remote',
      '--started-by',
      'daemon',
      '--existing-session',
      'sess-exact-live',
    ].join(' ');
    const oldCommand = 'happier session --existing-session sess-reused';
    const trackedSessionsByKey = new Map<SessionTrackingKey, any>([
      [legacyPidSessionTrackingKey(samePid), {
        trackingKey: legacyPidSessionTrackingKey(samePid),
        pid: samePid,
        happySessionId: 'sess-exact-live',
        processStartTimeMs: 1_000,
        processCommandHash: hashProcessCommand(sameCommand),
      }],
      [legacyPidSessionTrackingKey(reusedPid), {
        trackingKey: legacyPidSessionTrackingKey(reusedPid),
        pid: reusedPid,
        happySessionId: 'sess-reused',
        processStartTimeMs: 2_000,
        processCommandHash: hashProcessCommand(oldCommand),
      }],
      [legacyPidSessionTrackingKey(heldPid), {
        trackingKey: legacyPidSessionTrackingKey(heldPid),
        pid: heldPid,
        happySessionId: 'sess-held',
        startedBy: 'daemon',
        childProcess: { pid: heldPid, exitCode: null, signalCode: null },
        processStartTimeMs: 2_000,
        processCommandHash: hashProcessCommand(oldCommand),
      }],
    ]);

    const killSpy = vi.spyOn(process, 'kill').mockImplementation(((
      targetPid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if ((targetPid === samePid || targetPid === reusedPid) && signal === 0) {
        return true;
      }
      if (targetPid === heldPid && signal === 0) {
        throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
      }
      throw new Error(`unexpected process signal ${String(signal)} for ${targetPid}`);
    }) as typeof process.kill);
    const cleanupReusedPid = vi.fn(async () => undefined);
    const onChildExited = vi.fn(async (targetPid: number) => {
      await cleanupReusedPid();
      trackedSessionsByKey.delete(legacyPidSessionTrackingKey(targetPid));
    });
    const readProcessIdentityByPidFn = vi.fn(async (pid: number) => ({
      pid,
      processStartTimeMs: pid === samePid ? 1_000 : 9_000,
      command: pid === samePid ? `${sameCommand} --same-process-command-drift` : 'foreign reused command',
    }));
    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    startDaemonHeartbeatLoop({
      trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      onChildExited,
      pidSafetyDependencies: {
        readProcessIdentityByPidFn,
      },
      fileState: {
        pid: process.pid,
        httpPort: 8765,
        startedAt: Date.now(),
        startedWithCliVersion: '1.0.0',
        daemonLogPath: '/tmp/daemon.log',
      },
      currentCliVersion: '1.0.0',
    });

    expect(setIntervalSpy).toHaveBeenCalled();
    const tick: (() => Promise<void>) | undefined = (globalThis as any).__tick;
    expect(tick).toBeTypeOf('function');

    await tick!();
    await tick!();

    expect(onChildExited).toHaveBeenCalledTimes(1);
    expect(onChildExited).toHaveBeenCalledWith(
      reusedPid,
      expect.objectContaining({ reason: 'process-missing' }),
    );
    expect(trackedSessionsByKey.has(legacyPidSessionTrackingKey(samePid))).toBe(true);
    expect(trackedSessionsByKey.has(legacyPidSessionTrackingKey(reusedPid))).toBe(false);
    expect(trackedSessionsByKey.has(legacyPidSessionTrackingKey(heldPid))).toBe(true);
    expect(cleanupReusedPid).toHaveBeenCalledOnce();
    expect(readProcessIdentityByPidFn).toHaveBeenCalledWith(samePid);
    expect(readProcessIdentityByPidFn).toHaveBeenCalledWith(reusedPid);
    expect(killSpy.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
  });

  it('does not publish PID cleanup or self-restart after shutdown begins during exact identity proof', async () => {
    vi.mocked(readDaemonState).mockResolvedValue({
      pid: process.pid,
      httpPort: 4001,
      startedAt: Date.now(),
      startedWithCliVersion: '1.0.0',
      lastHeartbeatAt: Date.now(),
    });

    const setIntervalSpy = vi.spyOn(global, 'setInterval').mockImplementation(((handler: (...args: any[]) => any) => {
      (globalThis as any).__tick = handler;
      return 1 as any;
    }) as any);
    const pid = 111114;
    const command =
      'happier session --existing-session sess-quiescing';
    const trackedSessionsByKey = new Map<SessionTrackingKey, any>([[
      legacyPidSessionTrackingKey(pid),
      {
        trackingKey: legacyPidSessionTrackingKey(pid),
        pid,
        happySessionId: 'sess-quiescing',
        processStartTimeMs: 1_000,
        processCommandHash: hashProcessCommand(command),
      },
    ]]);
    vi.spyOn(process, 'kill').mockImplementation(((
      targetPid: number,
      signal?: NodeJS.Signals | number,
    ) => {
      if (targetPid === pid && signal === 0) return true;
      throw new Error(`unexpected process signal ${String(signal)} for ${targetPid}`);
    }) as typeof process.kill);
    let markIdentityReadEntered: (() => void) | null = null;
    const identityReadEntered = new Promise<void>((resolve) => {
      markIdentityReadEntered = resolve;
    });
    let resolveIdentityRead!: (
      identity: Readonly<{
        pid: number;
        processStartTimeMs: number;
        command: string;
      }>,
    ) => void;
    const identityReadResult = new Promise<Readonly<{
      pid: number;
      processStartTimeMs: number;
      command: string;
    }>>((resolve) => {
      resolveIdentityRead = resolve;
    });
    const onChildExited = vi.fn(async () => undefined);
    const requestSelfRestart = vi.fn(async () => ({
      status: 'replacement_not_confirmed' as const,
    }));
    let shuttingDown = false;

    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    startDaemonHeartbeatLoop({
      trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      onChildExited,
      pidSafetyDependencies: {
        readProcessIdentityByPidFn: vi.fn(async () => {
          markIdentityReadEntered?.();
          return await identityReadResult;
        }),
      },
      fileState: {
        pid: process.pid,
        httpPort: 8765,
        startedAt: Date.now(),
        startedWithCliVersion: '0.9.0',
        daemonLogPath: '/tmp/daemon.log',
      },
      currentCliVersion: '0.9.0',
      requestSelfRestart,
      isShuttingDown: () => shuttingDown,
    });

    expect(setIntervalSpy).toHaveBeenCalled();
    const tick: (() => Promise<void>) | undefined =
      (globalThis as any).__tick;
    expect(tick).toBeTypeOf('function');

    const tickPromise = tick!();
    await identityReadEntered;
    shuttingDown = true;
    resolveIdentityRead({
      pid,
      processStartTimeMs: 2_000,
      command: 'foreign reused process',
    });
    await tickPromise;

    expect(onChildExited).not.toHaveBeenCalled();
    expect(requestSelfRestart).not.toHaveBeenCalled();
    expect(trackedSessionsByKey.has(legacyPidSessionTrackingKey(pid))).toBe(true);
  });

  it('uses a sub-minute default heartbeat interval for state freshness', async () => {
    delete process.env.HAPPIER_DAEMON_HEARTBEAT_INTERVAL;
    vi.mocked(readDaemonState).mockResolvedValue({
      pid: process.pid,
      httpPort: 4001,
      startedAt: Date.now(),
      startedWithCliVersion: '1.0.0',
      lastHeartbeatAt: Date.now(),
    });

    const setIntervalSpy = vi.spyOn(global, 'setInterval').mockImplementation(((handler: (...args: any[]) => any) => {
      (globalThis as any).__tick = handler;
      return 1 as any;
    }) as any);

    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    startDaemonHeartbeatLoop({
      trackedSessionsByKey: new Map(),
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      fileState: {
        pid: process.pid,
        httpPort: 8765,
        startedAt: Date.now(),
        startedWithCliVersion: '1.0.0',
        daemonLogPath: '/tmp/daemon.log',
      },
      currentCliVersion: '1.0.0',
    });

    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 30_000);
  });

  it('removes stale session runner markers when onChildExited is not provided', async () => {
    vi.mocked(readDaemonState).mockResolvedValue({
      pid: process.pid,
      httpPort: 4001,
      startedAt: Date.now(),
      startedWithCliVersion: '1.0.0',
      lastHeartbeatAt: Date.now(),
    });

    const setIntervalSpy = vi.spyOn(global, 'setInterval').mockImplementation(((handler: (...args: any[]) => any) => {
      (globalThis as any).__tick = handler;
      return 1 as any;
    }) as any);

    const pid = 222222;
    const runnerPid = 333333;
    const trackedSessionsByKey = new Map<SessionTrackingKey, any>([
      [legacyPidSessionTrackingKey(pid), { trackingKey: legacyPidSessionTrackingKey(pid), pid, sessionRunnerPid: runnerPid, happySessionId: 'sess-2' }],
    ]);

    const originalKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation(((targetPid: number, signal?: any) => {
      if (targetPid === pid && signal === 0) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
      }
      return originalKill(targetPid, signal as any);
    }) as any);

    vi.mocked(removeSessionMarkerIfOwned).mockClear();

    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    startDaemonHeartbeatLoop({
      trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      fileState: {
        pid: process.pid,
        httpPort: 8765,
        startedAt: Date.now(),
        startedWithCliVersion: '1.0.0',
        daemonLogPath: '/tmp/daemon.log',
      },
      currentCliVersion: '1.0.0',
    });

    expect(setIntervalSpy).toHaveBeenCalled();
    const tick: (() => Promise<void>) | undefined = (globalThis as any).__tick;
    expect(tick).toBeTypeOf('function');

    await tick!();

    // One marker per Session (named by its key) covers both wrapper and runner pids.
    expect(
      vi.mocked(removeSessionMarkerIfOwned).mock.calls
        .map(([input]) => input.trackingKey),
    ).toEqual(
      expect.arrayContaining([legacyPidSessionTrackingKey(pid)]),
    );
  });

  it('does not prune sessions when kill(0) fails with EPERM (process exists but permission denied)', async () => {
    vi.mocked(readDaemonState).mockResolvedValue({
      pid: process.pid,
      httpPort: 4001,
      startedAt: Date.now(),
      startedWithCliVersion: '1.0.0',
      lastHeartbeatAt: Date.now(),
    });

    const setIntervalSpy = vi.spyOn(global, 'setInterval').mockImplementation(((handler: (...args: any[]) => any) => {
      (globalThis as any).__tick = handler;
      return 1 as any;
    }) as any);

    const pid = 444444;
    const trackedSessionsByKey = new Map<SessionTrackingKey, any>([[legacyPidSessionTrackingKey(pid), { trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId: 'sess-3' }]]);

    const originalKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation(((targetPid: number, signal?: any) => {
      if (targetPid === pid && signal === 0) {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      }
      return originalKill(targetPid, signal as any);
    }) as any);

    const onChildExitedMock = vi.fn();
    const onChildExited = (targetPid: number, exit: any) => {
      onChildExitedMock(targetPid, exit);
      trackedSessionsByKey.delete(legacyPidSessionTrackingKey(targetPid));
    };

    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    startDaemonHeartbeatLoop({
      trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      onChildExited,
      fileState: {
        pid: process.pid,
        httpPort: 8765,
        startedAt: Date.now(),
        startedWithCliVersion: '1.0.0',
        daemonLogPath: '/tmp/daemon.log',
      },
      currentCliVersion: '1.0.0',
    });

    expect(setIntervalSpy).toHaveBeenCalled();
    const tick: (() => Promise<void>) | undefined = (globalThis as any).__tick;
    expect(tick).toBeTypeOf('function');

    await tick!();

    expect(onChildExitedMock).not.toHaveBeenCalled();
    expect(trackedSessionsByKey.has(legacyPidSessionTrackingKey(pid))).toBe(true);
  });
});
