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
  writeDaemonState: vi.fn(),
}));

import { readDaemonState } from '@/persistence';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

describe('ended-runner execution run marker gc', () => {
  const originalHappyHomeDir = process.env.HAPPIER_HOME_DIR;
  let happyHomeDir: string;

  beforeEach(() => {
    happyHomeDir = join(tmpdir(), `happier-cli-heartbeat-gc-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    process.env.HAPPIER_DAEMON_HEARTBEAT_INTERVAL = '1';
    process.env.HAPPIER_DAEMON_EXECUTION_RUN_TERMINAL_TTL_MS = '1';
    vi.useFakeTimers();
    vi.resetModules();
  });

  afterEach(() => {
    delete process.env.HAPPIER_DAEMON_HEARTBEAT_INTERVAL;
    delete process.env.HAPPIER_DAEMON_EXECUTION_RUN_TERMINAL_TTL_MS;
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

  it('expires retained ephemeral Run files without a daemon restart or runner exit', async () => {
    const { collectEndedExecutionRunMarkers, startDaemonHeartbeatLoop } = await import('./heartbeat');
    const { listExecutionRunMarkers, readRetainedExecutionRunRecord, retainExecutionRunState, writeExecutionRunMarker }
      = await import('@/daemon/executionRunRegistry');
    let heartbeat: (() => Promise<void>) | undefined;
    vi.spyOn(global, 'setInterval').mockImplementation(((tick: () => Promise<void>) => {
      heartbeat = tick;
      return 1;
    }) as typeof setInterval);
    const trackedSessionsByKey = new Map();
    const retire = vi.fn((reason?: 'expired_ephemeral_runs') =>
      collectEndedExecutionRunMarkers(trackedSessionsByKey, reason));
    const startedAtMs = Date.now();
    startDaemonHeartbeatLoop({
      trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      retireEndedRunnerOwnedState: retire,
      fileState: { pid: process.pid, httpPort: 4001, startedAt: startedAtMs, startedWithCliVersion: '1.0.0' },
      currentCliVersion: '1.0.0',
    });
    await retire.mock.results[0]?.value;
    if (!heartbeat) throw new Error('Missing daemon heartbeat');

    const runId = 'terminal-without-runner-exit';
    const finishedAtMs = startedAtMs + 1;
    const run = {
      runId, callId: 'call', sidechainId: 'side', sessionId: 'session', depth: 0,
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, backendId: 'claude',
      intent: 'agent', instructions: '', permissionMode: 'default', status: 'succeeded',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming',
      startedAtMs, finishedAtMs, resumeHandle: null,
    } as const;
    vi.setSystemTime(finishedAtMs);
    await retainExecutionRunState(run);
    await writeExecutionRunMarker({
      pid: process.pid, happySessionId: run.sessionId, runId,
      callId: run.callId, sidechainId: run.sidechainId, intent: run.intent,
      backendTarget: { kind: 'backend', backendId: 'claude' }, status: run.status, retentionPolicy: run.retentionPolicy,
      startedAtMs, updatedAtMs: finishedAtMs, finishedAtMs,
    });

    await heartbeat();
    expect((await listExecutionRunMarkers()).map(marker => marker.runId)).toContain(runId);
    expect(await readRetainedExecutionRunRecord(runId)).not.toBeNull();

    vi.setSystemTime(finishedAtMs + 4);
    await heartbeat();
    expect(await listExecutionRunMarkers()).toEqual([]);
    expect(await readRetainedExecutionRunRecord(runId)).toBeNull();
  });

  it('removes stale terminal execution run markers in the ended-runner retirement pass', async () => {
    vi.mocked(readDaemonState).mockResolvedValue({
      pid: process.pid,
      httpPort: 4001,
      startedAt: Date.now(),
      startedWithCliVersion: '1.0.0',
      lastHeartbeatAt: Date.now(),
    });


    const { writeExecutionRunMarker, listExecutionRunMarkers } = await import('@/daemon/executionRunRegistry');
    await writeExecutionRunMarker({
      pid: process.pid,
      happySessionId: 'sess-1',
      runId: 'run_terminal_old',
      callId: 'call_1',
      sidechainId: 'side_1',
      intent: 'review',
      backendTarget: { kind: 'backend', backendId: 'claude' },
      status: 'succeeded',
      startedAtMs: Date.now() - 10_000,
      updatedAtMs: Date.now() - 9_000,
      finishedAtMs: Date.now() - 8_000,
    });

    // Ensure marker exists before heartbeat runs.
    expect((await listExecutionRunMarkers()).some((m) => m.runId === 'run_terminal_old')).toBe(true);

    const { collectEndedExecutionRunMarkers } = await import('./heartbeat');
    // One ended-runner retirement pass (startup or a runner exit edge).
    await collectEndedExecutionRunMarkers(new Map([[legacyPidSessionTrackingKey(process.pid), { trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, happySessionId: 'sess-1', machineId: 'm1' } as any]]));

    const after = await listExecutionRunMarkers();
    expect(after.some((m) => m.runId === 'run_terminal_old')).toBe(false);
  });
});
