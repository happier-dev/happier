import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./controlClient', () => ({
  inspectDaemonRunningStateAndCleanupStaleState: vi.fn(async () => ({ status: 'not-running' })),
  isDaemonRunningCurrentlyInstalledHappyVersion: vi.fn(),
}));

vi.mock('@/daemon/runtime/spawnDetachedDaemonStartSync', () => ({
  spawnDetachedDaemonStartSync: vi.fn(),
}));

import { ensureDaemonRunningForSessionCommand } from './ensureDaemon';
import { inspectDaemonRunningStateAndCleanupStaleState, isDaemonRunningCurrentlyInstalledHappyVersion } from './controlClient';
import { spawnDetachedDaemonStartSync } from '@/daemon/runtime/spawnDetachedDaemonStartSync';

describe('ensureDaemonRunningForSessionCommand', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('polls daemon readiness after spawning', async () => {
    const isRunning = vi.mocked(isDaemonRunningCurrentlyInstalledHappyVersion);
    isRunning
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const unref = vi.fn();
    vi.mocked(spawnDetachedDaemonStartSync).mockResolvedValue({ unref, pid: 4343, exitCode: null, signalCode: null } as any);

    vi.useFakeTimers();
    const promise = ensureDaemonRunningForSessionCommand();
    await vi.advanceTimersByTimeAsync(1000);
    await promise;

    expect(spawnDetachedDaemonStartSync).toHaveBeenCalledTimes(1);
    expect(unref).toHaveBeenCalledTimes(1);
    expect(isRunning).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['another start already holds the daemon', 'starting'],
    ['the start is this one', 'not-running'],
  ] as const)('waits until the daemon answers however long it starts, when %s', async (_name, status) => {
    vi.useFakeTimers();
    const readyAt = Date.now() + 150_000;
    const ready = () => Date.now() >= readyAt;
    vi.mocked(isDaemonRunningCurrentlyInstalledHappyVersion).mockImplementation(async () => ready());
    vi.mocked(inspectDaemonRunningStateAndCleanupStaleState).mockImplementation(async () =>
      status === 'starting' && !ready() ? { status, pid: 4242 } : { status: 'not-running' });
    // A second start ends at once when another one already holds the daemon.
    vi.mocked(spawnDetachedDaemonStartSync).mockResolvedValue({
      unref: vi.fn(), pid: 4343, exitCode: status === 'starting' ? 1 : null, signalCode: null,
    } as any);

    let settledAt: number | null = null;
    const promise = ensureDaemonRunningForSessionCommand().then(() => { settledAt = Date.now(); });
    await vi.advanceTimersByTimeAsync(160_000);
    await promise;
    expect(settledAt).toBeGreaterThanOrEqual(readyAt);
  });

  it('stops waiting when the start ends without a daemon', async () => {
    vi.useFakeTimers();
    vi.mocked(isDaemonRunningCurrentlyInstalledHappyVersion).mockResolvedValue(false);
    vi.mocked(inspectDaemonRunningStateAndCleanupStaleState).mockResolvedValue({ status: 'not-running' });
    vi.mocked(spawnDetachedDaemonStartSync).mockResolvedValue({ unref: vi.fn(), pid: 4343, exitCode: 1, signalCode: null } as any);
    let settled = false;
    const promise = ensureDaemonRunningForSessionCommand().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(settled).toBe(true);
    await promise;
  });
});
