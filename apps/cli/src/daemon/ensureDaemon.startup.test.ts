import { isatty } from 'node:tty';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:tty', () => ({ isatty: vi.fn() }));

vi.mock('./controlClient', () => ({
  inspectDaemonRunningStateAndCleanupStaleState: vi.fn(),
}));

vi.mock('@/daemon/runtime/spawnDetachedDaemonStartSync', () => ({
  spawnDetachedDaemonStartSync: vi.fn(),
}));

import { ensureDaemonRunningForSessionCommand } from './ensureDaemon';
import { inspectDaemonRunningStateAndCleanupStaleState } from './controlClient';
import { captureConsoleText, captureStderr } from '@/testkit/logger/captureOutput';
import { spawnDetachedDaemonStartSync } from '@/daemon/runtime/spawnDetachedDaemonStartSync';

const DAEMON_STATE = { pid: 4343, httpPort: 0, startedAt: 0, startedWithCliVersion: 'unused' };
const spawned = (exitCode: number | null) =>
  ({ unref: vi.fn(), pid: 4343, exitCode, signalCode: null }) as unknown as Awaited<ReturnType<typeof spawnDetachedDaemonStartSync>>;

describe('ensureDaemonRunningForSessionCommand', () => {
  const originalArgv = process.argv;

  afterEach(() => {
    process.argv = originalArgv;
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it('waits past the reporting checkpoint and past the unanswering start until the daemon answers', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    vi.mocked(spawnDetachedDaemonStartSync).mockResolvedValue(spawned(null));
    // Nothing yet, then the lock, then a published start that doesn't answer yet, then the daemon.
    vi.mocked(inspectDaemonRunningStateAndCleanupStaleState).mockImplementation(async () => {
      const elapsed = Date.now() - startedAt;
      if (elapsed < 20_000) return { status: 'not-running' };
      if (elapsed < 70_000) return { status: 'starting', pid: 4343 };
      if (elapsed < 150_000) return { status: 'starting', state: DAEMON_STATE };
      return { status: 'running', state: DAEMON_STATE };
    });

    let settledAfter: number | null = null;
    const ensured = ensureDaemonRunningForSessionCommand().then(() => { settledAfter = Date.now() - startedAt; });
    await vi.advanceTimersByTimeAsync(160_000);
    await ensured;
    expect(settledAfter).toBeGreaterThanOrEqual(150_000);
  });

  it.each([
    { args: ['claude'], starting: false, attached: true, showsProgress: true },
    { args: ['resume'], starting: true, attached: true, showsProgress: true },
    { args: ['claude', '--print', 'question'], starting: false, attached: true, showsProgress: false },
    { args: ['claude'], starting: false, attached: false, showsProgress: false },
  ])('reports a background service wait in an interactive Agent launch ($args, $starting, $attached)', async ({
    args, starting, attached, showsProgress,
  }) => {
    vi.useFakeTimers();
    vi.mocked(isatty).mockReturnValue(attached);
    process.argv = [...originalArgv.slice(0, 2), ...args];
    const startedAt = Date.now();
    vi.mocked(spawnDetachedDaemonStartSync).mockResolvedValue(spawned(null));
    vi.mocked(inspectDaemonRunningStateAndCleanupStaleState).mockImplementation(async () =>
      Date.now() - startedAt >= 10_000 ? { status: 'running', state: DAEMON_STATE }
        : starting ? { status: 'starting', pid: 4343 } : { status: 'not-running' });
    const output = captureStderr();
    try {
      const ensured = ensureDaemonRunningForSessionCommand();
      await vi.advanceTimersByTimeAsync(1_000);
      const duringStartup = output.text();
      await vi.advanceTimersByTimeAsync(11_000);
      await ensured;
      expect(duringStartup.includes('Waiting for the Happier background service')).toBe(showsProgress);
    } finally {
      output.restore();
    }
  });

  it('stops waiting and says why when the daemon needs a usable Home certificate', async () => {
    vi.useFakeTimers();
    vi.mocked(spawnDetachedDaemonStartSync).mockResolvedValue(spawned(null));
    vi.mocked(inspectDaemonRunningStateAndCleanupStaleState)
      .mockResolvedValueOnce({ status: 'not-running' })
      .mockResolvedValue({ status: 'starting', state: { ...DAEMON_STATE, homeRoute: { carrier: null, certificateReason: 'rejected' } } });
    const output = captureConsoleText();
    try {
      let settled = false;
      const ensured = ensureDaemonRunningForSessionCommand().then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(settled).toBe(true);
      await ensured;
      expect(output.text()).toContain('refused the configured client certificate');
    } finally {
      output.restore();
    }
  });

  it('joins a start already in progress instead of starting a second daemon', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    vi.mocked(inspectDaemonRunningStateAndCleanupStaleState).mockImplementation(async () =>
      Date.now() - startedAt < 10_000 ? { status: 'starting', pid: 4242 } : { status: 'running', state: DAEMON_STATE });

    let settledAfter: number | null = null;
    const ensured = ensureDaemonRunningForSessionCommand().then(() => { settledAfter = Date.now() - startedAt; });
    await vi.advanceTimersByTimeAsync(12_000);
    await ensured;
    expect(settledAfter).toBeGreaterThanOrEqual(10_000);
    expect(spawnDetachedDaemonStartSync).not.toHaveBeenCalled();
  });

  it('shares one start between the early and the later request of a command', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    // The new daemon needs seconds before it publishes anything; a second one would end against the first.
    vi.mocked(inspectDaemonRunningStateAndCleanupStaleState).mockImplementation(async () =>
      Date.now() - startedAt < 10_000 ? { status: 'not-running' } : { status: 'running', state: DAEMON_STATE });
    vi.mocked(spawnDetachedDaemonStartSync).mockResolvedValueOnce(spawned(null)).mockResolvedValue(spawned(1));

    const early = ensureDaemonRunningForSessionCommand();
    await vi.advanceTimersByTimeAsync(2_000);
    let settledAfter: number | null = null;
    const later = ensureDaemonRunningForSessionCommand().then(() => { settledAfter = Date.now() - startedAt; });
    await vi.advanceTimersByTimeAsync(12_000);
    await Promise.all([early, later]);
    expect(settledAfter).toBeGreaterThanOrEqual(10_000);
    expect(spawnDetachedDaemonStartSync).toHaveBeenCalledTimes(1);
  });

  it('stops waiting when the start ends without a daemon', async () => {
    vi.useFakeTimers();
    vi.mocked(inspectDaemonRunningStateAndCleanupStaleState).mockResolvedValue({ status: 'not-running' });
    vi.mocked(spawnDetachedDaemonStartSync).mockResolvedValue(spawned(1));
    let settled = false;
    const ensured = ensureDaemonRunningForSessionCommand().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(settled).toBe(true);
    await ensured;
  });
});
