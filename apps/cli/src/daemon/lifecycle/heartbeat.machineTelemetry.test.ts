import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    readFileSync: vi.fn(() => JSON.stringify({ version: '1.0.0' }) as any),
  };
});

vi.mock('@/persistence', () => ({
  readDaemonState: vi.fn(),
  writeDaemonStateIfLockOwned: vi.fn(),
}));

import { readDaemonState, writeDaemonStateIfLockOwned } from '@/persistence';

type PublishedState = {
  status?: string;
  telemetryV1?: unknown;
  [key: string]: unknown;
};

describe('startDaemonHeartbeatLoop machine telemetry sharing', () => {
  const originalHappyHomeDir = process.env.HAPPIER_HOME_DIR;
  let happyHomeDir: string;

  beforeEach(() => {
    happyHomeDir = join(tmpdir(), `happier-cli-heartbeat-telemetry-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    process.env.HAPPIER_DAEMON_HEARTBEAT_INTERVAL = '1000';
    vi.useFakeTimers();
    vi.resetModules();
  });

  afterEach(() => {
    delete process.env.HAPPIER_DAEMON_HEARTBEAT_INTERVAL;
    if (existsSync(happyHomeDir)) {
      rmSync(happyHomeDir, { recursive: true, force: true });
    }
    if (originalHappyHomeDir === undefined) {
      delete process.env.HAPPIER_HOME_DIR;
    } else {
      process.env.HAPPIER_HOME_DIR = originalHappyHomeDir;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function runTick(params: Readonly<{
    machineProfilesV1?: Record<string, unknown>;
    initialState: PublishedState | null;
  }>): Promise<Readonly<{ published: PublishedState | null; publishCount: number }>> {
    vi.mocked(readDaemonState).mockResolvedValue({
      pid: process.pid,
      httpPort: 8765,
      startedAt: Date.now(),
      startedWithCliVersion: '1.0.0',
      lastHeartbeatAt: Date.now(),
    } as any);
    vi.mocked(writeDaemonStateIfLockOwned).mockReturnValue(true);

    const { accountSettingsParse } = await import('@happier-dev/protocol');
    const { setActiveAccountSettingsSnapshot } = await import('@/settings/accountSettings/activeAccountSettingsSnapshot');
    setActiveAccountSettingsSnapshot({
      source: 'cache',
      settings: accountSettingsParse({ machineProfilesV1: params.machineProfilesV1 ?? {} }),
      settingsVersion: 1,
      loadedAtMs: Date.now(),
      settingsSecretsReadKeys: [],
    });

    let published: PublishedState | null = params.initialState;
    let publishCount = 0;
    const apiMachine = {
      updateDaemonState: async (handler: (state: PublishedState | null) => PublishedState) => {
        const next = handler(published);
        if (next === published) return;
        published = next;
        publishCount += 1;
      },
    };

    let tick: (() => Promise<void>) | undefined;
    vi.spyOn(global, 'setInterval').mockImplementation(((handler: () => Promise<void>) => {
      tick = handler;
      return 1 as any;
    }) as any);

    const { startDaemonHeartbeatLoop } = await import('./heartbeat');
    startDaemonHeartbeatLoop({
      pidToTrackedSession: new Map(),
      spawnResourceCleanupByPid: new Map(),
      sessionAttachCleanupByPid: new Map(),
      getApiMachineForSessions: () => apiMachine as any,
      controlPort: 8765,
      fileState: {
        pid: process.pid,
        httpPort: 8765,
        startedAt: Date.now(),
        startedWithCliVersion: '1.0.0',
        machineId: 'm1',
      },
      currentCliVersion: '1.0.0',
      requestShutdown: vi.fn(),
      sampleMachineTelemetry: async () => ({
        v: 1,
        sampledAtMs: 1_000,
        cpuPercent: 12,
        lastInteractionAtMs: null,
        sleepInhibition: { v: 1, active: false, provider: 'none', startedAtMs: null, expiresAtMs: null },
      }),
    } as any);

    if (!tick) throw new Error('Heartbeat did not register its timer');
    await tick();
    return { published, publishCount };
  }

  it('publishes telemetry only when the machine profile opts in', async () => {
    const result = await runTick({
      machineProfilesV1: { m1: { shareMachineTelemetry: true } },
      initialState: { status: 'running' },
    });

    expect(result.publishCount).toBe(1);
    expect(result.published?.telemetryV1).toMatchObject({ sampledAtMs: 1_000, cpuPercent: 12 });
  });

  it('publishes nothing and clears a previously shared snapshot when telemetry is off', async () => {
    const cleared = await runTick({
      machineProfilesV1: {},
      initialState: { status: 'running', telemetryV1: { sampledAtMs: 1 } },
    });
    expect(cleared.publishCount).toBe(1);
    expect(cleared.published).toEqual({ status: 'running' });

    const idle = await runTick({
      machineProfilesV1: {},
      initialState: { status: 'running' },
    });
    expect(idle.publishCount).toBe(0);
  });
});
