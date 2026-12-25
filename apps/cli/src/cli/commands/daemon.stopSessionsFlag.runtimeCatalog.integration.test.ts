import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configuration } from '@/configuration';
import type { DaemonRunningInspection } from '@/daemon/controlClient';
import type { HappyProcessInfo } from '@/daemon/doctor';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { captureStdout } from '@/testkit/logger/captureOutput';

const { findAllHappyProcessesMock, inspectDaemonMock, stopDaemonMock, stopAllDaemonsBestEffortMock } = vi.hoisted(() => ({
  findAllHappyProcessesMock: vi.fn<() => Promise<HappyProcessInfo[]>>(async () => []),
  inspectDaemonMock: vi.fn<() => Promise<DaemonRunningInspection>>(async () => ({ status: 'not-running' })),
  stopDaemonMock: vi.fn(),
  stopAllDaemonsBestEffortMock: vi.fn(),
}));

vi.mock('@/daemon/doctor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/doctor')>();
  return {
    ...actual,
    findAllHappyProcesses: findAllHappyProcessesMock,
  };
});

vi.mock('@/daemon/controlClientCore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/controlClientCore')>();
  return {
    ...actual,
    inspectDaemonRunningStateAndCleanupStaleState: inspectDaemonMock,
    checkIfDaemonRunningAndCleanupStaleState: vi.fn(async () => false),
    stopDaemon: stopDaemonMock,
  };
});

vi.mock('@/daemon/controlClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/controlClient')>();
  return {
    ...actual,
    inspectDaemonRunningStateAndCleanupStaleState: inspectDaemonMock,
    checkIfDaemonRunningAndCleanupStaleState: vi.fn(async () => false),
    listDaemonSessions: vi.fn(async () => []),
    stopDaemon: stopDaemonMock,
    stopDaemonSession: vi.fn(async () => false),
  };
});

vi.mock('@/daemon/multiDaemon', () => ({
  listDaemonStatusesForAllKnownServers: vi.fn(async () => []),
  stopAllDaemonsBestEffort: stopAllDaemonsBestEffortMock,
}));

import { handleDaemonCliCommand } from './daemon';

describe('handleDaemonCliCommand: daemon stop --kill-sessions', () => {
  const envScope = createEnvKeyScope(['HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK']);

  beforeEach(() => {
    stopAllDaemonsBestEffortMock.mockResolvedValue({ status: 'stopped', stoppedCount: 1 });
  });

  it('reports no running daemons from stop-all when the durable inventory is empty', async () => {
    stopAllDaemonsBestEffortMock.mockResolvedValue({ status: 'not_running' });
    vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit:0'); }) as never);
    const stdout = captureStdout();
    try {
      await expect(handleDaemonCliCommand({ args: ['daemon', 'stop', '--all'] } as never)).rejects.toThrow('exit:0');
      expect(stdout.text()).toContain('No daemons were running');
    } finally {
      stdout.restore();
    }
  });

  it('reports when an unresponsive daemon was force-stopped', async () => {
    stopDaemonMock.mockResolvedValue({ status: 'stopped', method: 'force' });
    vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exit:0'); }) as never);
    const stdout = captureStdout();
    try {
      await expect(handleDaemonCliCommand({ args: ['daemon', 'stop'] } as never)).rejects.toThrow('exit:0');
      expect(stdout.text()).toMatch(/did not respond.*force-stopped/i);
    } finally {
      stdout.restore();
    }
  });

  afterEach(() => {
    envScope.restore();
    findAllHappyProcessesMock.mockReset();
    findAllHappyProcessesMock.mockResolvedValue([]);
    inspectDaemonMock.mockReset();
    inspectDaemonMock.mockImplementation(async () => ({ status: 'not-running' as const }));
    stopDaemonMock.mockReset();
    stopAllDaemonsBestEffortMock.mockReset();
    vi.restoreAllMocks();
  });

  it('passes stopSessions to stopDaemon', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? ''}`);
    }) as any);
    stopDaemonMock.mockResolvedValue({ status: 'stopped', method: 'graceful' });
    const stdout = captureStdout();

    try {
      await expect(
        handleDaemonCliCommand({
          args: ['daemon', 'stop', '--kill-sessions'],
        } as any),
      ).rejects.toThrow(/exit:0/);
    } finally {
      stdout.restore();
    }

    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(stopDaemonMock).toHaveBeenCalledWith({ stopSessions: true });
    expect(stdout.text()).toBe('- [..] Stopping daemon\n- [✓] Stopped daemon\n');
  }, 60_000);

  it('keeps daemon stop --all --json output silent for machine callers', async () => {
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? ''}`);
    }) as any);
    const stdout = captureStdout();

    try {
      await expect(
        handleDaemonCliCommand({
          args: ['daemon', 'stop', '--all', '--json'],
        } as any),
      ).rejects.toThrow(/exit:0/);
    } finally {
      stdout.restore();
    }

    expect(stdout.text()).toBe('');
  }, 60_000);

  it('passes stopSessions to stopAllDaemonsBestEffort when --all is present', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? ''}`);
    }) as any);

    await expect(
      handleDaemonCliCommand({
        args: ['daemon', 'stop', '--all', '--kill-sessions'],
      } as any),
    ).rejects.toThrow(/exit:0/);

    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(stopAllDaemonsBestEffortMock).toHaveBeenCalledWith({ stopSessions: true });
  }, 60_000);

  it('stops every daemon without stopping sessions by default', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? ''}`);
    }) as any);

    await expect(
      handleDaemonCliCommand({
        args: ['daemon', 'stop', '--all'],
      } as any),
    ).rejects.toThrow(/exit:0/);

    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(stopAllDaemonsBestEffortMock).toHaveBeenCalledWith({ stopSessions: false });
  }, 60_000);

  it('fails closed when the current relay owner source is unknown', async () => {
    envScope.patch({ HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK: '1' });
    inspectDaemonMock.mockResolvedValue({ status: 'not-running' });
    findAllHappyProcessesMock.mockResolvedValue([{
      pid: process.pid + 1_000,
      command: `${process.execPath} ${process.cwd()}/src/index.ts daemon start-sync`,
      type: 'dev-daemon',
      // Only a process that names this home and lifecycle counts as its daemon.
      daemonOwnershipEnvironmentVariables: { HAPPIER_HOME_DIR: configuration.happyHomeDir,
        HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: process.env.HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID || configuration.activeServerId },
    }]);

    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit:${code ?? ''}`);
    }) as any);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      handleDaemonCliCommand({
        args: ['daemon', 'stop'],
      } as any),
    ).rejects.toThrow(/exit:1/);

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stopDaemonMock).not.toHaveBeenCalled();
    expect(errorSpy.mock.calls.flat().join(' ')).toContain('could not be determined safely');
  }, 60_000);
});
