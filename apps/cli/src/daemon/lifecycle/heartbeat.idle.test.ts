import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const procfsAccesses = vi.hoisted(() => [] as string[]);

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const record = (path: unknown) => {
    if (typeof path === 'string' && path.startsWith('/proc/')) procfsAccesses.push(path);
  };
  return {
    ...actual,
    readFileSync: vi.fn((...args: Parameters<typeof actual.readFileSync>) => {
      record(args[0]);
      return actual.readFileSync(...args);
    }),
    readlinkSync: vi.fn((...args: Parameters<typeof actual.readlinkSync>) => {
      record(args[0]);
      return actual.readlinkSync(...args);
    }),
  };
});

describe('daemon heartbeat idle cost', () => {
  const originalHome = process.env.HAPPIER_HOME_DIR;
  let home: string;

  beforeEach(() => {
    home = join(tmpdir(), `happier-heartbeat-idle-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    process.env.HAPPIER_HOME_DIR = home;
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (existsSync(home)) rmSync(home, { recursive: true, force: true });
    if (originalHome === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = originalHome;
  });

  it('writes no daemon state and retires ended-runner state only at startup over 5 idle minutes', async () => {
    // Drive each 30 s tick to completion (its file I/O is real), as the other heartbeat tests do.
    let tick: (() => Promise<void>) | null = null;
    vi.spyOn(global, 'setInterval').mockImplementation(((handler: () => Promise<void>) => { tick = handler; return 1; }) as never);
    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    const writeDaemonStateForCurrentOwner = vi.fn(() => true);
    const retireEndedRunnerOwnedState = vi.fn(async () => {});
    const releaseExitedForegroundOwners = vi.fn(async () => {});
    const handle = startDaemonHeartbeatLoop({
      trackedSessionsByKey: new Map(),
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      retireEndedRunnerOwnedState,
      releaseExitedForegroundOwners,
      fileState: { pid: process.pid, httpPort: 8765, startedAt: Date.now(), startedWithCliVersion: '1.0.0' },
      // The version poll is kept (L5 AMENDMENT_REQUIRED); its self-restart is a boundary stub here.
      currentCliVersion: '0.0.0-never-installed',
      requestSelfRestart: vi.fn(async () => ({ status: 'exited' as const })) as never,
      writeDaemonStateForCurrentOwner,
    } as never);
    try {
      // 5 idle minutes = 10 heartbeat ticks.
      for (let index = 0; index < 10; index++) await tick!();
      expect({
        stateWrites: writeDaemonStateForCurrentOwner.mock.calls.length,
        endedRunnerRetirements: retireEndedRunnerOwnedState.mock.calls.length,
        // Crashed terminal-started owners are observed once per tick, not by a 1 Hz timer.
        foregroundOwnerChecks: releaseExitedForegroundOwners.mock.calls.length,
      }).toEqual({ stateWrites: 0, endedRunnerRetirements: 1, foregroundOwnerChecks: 10 });
    } finally {
      expect(handle).toBe(1);
    }
  });

  it.skipIf(process.platform !== 'linux')('observes an adopted runner without reading unrelated process metadata', async () => {
    let tick: (() => Promise<void>) | undefined;
    vi.spyOn(global, 'setInterval').mockImplementation((handler) => {
      tick = async () => { await handler(); };
      return 1 as unknown as NodeJS.Timeout;
    });
    const { legacyPidSessionTrackingKey } = await import('../sessions/sessionTrackingKey');
    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    const trackingKey = legacyPidSessionTrackingKey(process.pid);
    const tracked = { trackingKey, pid: process.pid, startedBy: 'terminal', happySessionId: 'adopted-runner' };
    const onTrackedSessionHealthy = vi.fn(async () => {});
    const onChildExited = vi.fn(async () => {});
    startDaemonHeartbeatLoop({
      trackedSessionsByKey: new Map([[trackingKey, tracked]]),
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      onTrackedSessionHealthy,
      onChildExited,
      fileState: { pid: process.pid, httpPort: 8765, startedAt: Date.now(), startedWithCliVersion: '1.0.0' },
      currentCliVersion: '0.0.0-never-installed',
      requestSelfRestart: async () => ({ status: 'exited' }),
    });
    procfsAccesses.length = 0;
    await tick!();

    expect(onTrackedSessionHealthy).toHaveBeenCalledWith(tracked);
    expect(onChildExited).not.toHaveBeenCalled();
    const runnerReads = procfsAccesses
      .filter(path => path.startsWith(`/proc/${process.pid}/`))
      .map(path => path.split('/').at(-1));
    expect(runnerReads).toContain('stat');
    expect(runnerReads.filter(path => path && ['cgroup', 'cwd', 'exe', 'environ'].includes(path))).toEqual([]);
  });
});
