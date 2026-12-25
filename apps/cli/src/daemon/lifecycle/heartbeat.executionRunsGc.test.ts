import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

describe('ended-runner execution run marker gc', () => {
  const originalHappyHomeDir = process.env.HAPPIER_HOME_DIR;
  let happyHomeDir: string;

  beforeEach(() => {
    happyHomeDir = join(tmpdir(), `happier-cli-heartbeat-gc-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    process.env.HAPPIER_DAEMON_HEARTBEAT_INTERVAL = '1';
    process.env.HAPPIER_DAEMON_EXECUTION_RUN_TERMINAL_TTL_MS = '1';
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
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

  it('returns Run not found after natural ephemeral expiry in the same daemon', async () => {
    const { collectEndedExecutionRunMarkers, startDaemonHeartbeatLoop } = await import('./heartbeat');
    const { listExecutionRunMarkers, readRetainedExecutionRunRecord, retainExecutionRunState, writeExecutionRunMarker }
      = await import('@/daemon/executionRunRegistry');
    const { ExecutionRunHostBridge } = await import('@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge');
    const { createExecutionRunRpcActionDeps } = await import('@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction');
    const { resolveExecutionRunPolicy } = await import('@/agent/executionRuns/policy/executionRunPolicy');
    const { resolveComparableCliVersion } = await import('@/daemon/resolveComparableCliVersion');
    const manager = new ExecutionRunHostBridge({
      parentProvider: 'daemon.executionRuns', cwd: happyHomeDir, runtimeAccountId: 'owner', sendAcp: async () => {},
    });
    onTestFinished(() => manager.dispose());
    const deps = createExecutionRunRpcActionDeps({
      manager, context: { sessionId: null, cwd: happyHomeDir }, policy: resolveExecutionRunPolicy({}),
      isExecutionRunsEnabled: () => true,
    });
    let heartbeat: (() => Promise<void>) | undefined;
    vi.spyOn(global, 'setInterval').mockImplementation((tick) => {
      heartbeat = async () => { await tick(); };
      return setTimeout(() => {}, 0);
    });
    const trackedSessionsByKey = new Map();
    let retirement: Promise<void> | undefined;
    const currentCliVersion = resolveComparableCliVersion({ fallbackVersion: '1.0.0' });
    const startedAtMs = Date.now();
    startDaemonHeartbeatLoop({
      trackedSessionsByKey,
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      retireEndedRunnerOwnedState: reason => (retirement = collectEndedExecutionRunMarkers(trackedSessionsByKey, reason)),
      fileState: { pid: process.pid, httpPort: 4001, startedAt: startedAtMs, startedWithCliVersion: currentCliVersion },
      currentCliVersion,
    });
    await retirement;
    if (!heartbeat) throw new Error('Missing daemon heartbeat');

    const runId = 'terminal-without-runner-exit';
    const finishedAtMs = startedAtMs + 1;
    const run = {
      runId, callId: 'call', sidechainId: 'side', sessionId: null, depth: 0,
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, backendId: 'claude',
      intent: 'review', instructions: '', permissionMode: 'default', status: 'succeeded',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'streaming',
      startedAtMs, finishedAtMs, resumeHandle: null,
      requesterWorkAttributionV1: { serverId: 'home', accountId: 'owner', machineId: 'machine', installationId: 'installation' },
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
    const getRun = () => deps.executionRunGet(null, { runId }, {
      requesterWorkAttributionV1: run.requesterWorkAttributionV1,
    });
    expect(await getRun()).toMatchObject({ run: { runId, status: 'succeeded' } });

    vi.setSystemTime(finishedAtMs + 4);
    await heartbeat();
    expect(await listExecutionRunMarkers()).toEqual([]);
    expect(await readRetainedExecutionRunRecord(runId)).toBeNull();
    const cachedAfterExpiry = manager.get(runId);
    expect(await getRun()).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    expect(cachedAfterExpiry).toBeNull();
  }, 180_000);

  it('keeps the marker of a kept Run for a week and that of a one-off Run for hours', async () => {
    delete process.env.HAPPIER_DAEMON_EXECUTION_RUN_TERMINAL_TTL_MS;
    const { listExecutionRunMarkers, writeExecutionRunMarker } = await import('@/daemon/executionRunRegistry');
    const { collectEndedExecutionRunMarkers } = await import('./heartbeat');
    const hour = 60 * 60 * 1000;
    for (const [runId, retentionPolicy, hoursAgo] of [
      ['kept-9-hours', 'resumable', 9], ['one-off-9-hours', 'ephemeral', 9], ['one-off-5-hours', 'ephemeral', 5], ['kept-8-days', 'resumable', 8 * 24],
    ] as const) {
      const finishedAtMs = Date.now() - hoursAgo * hour;
      await writeExecutionRunMarker({
        pid: process.pid, happySessionId: 'sess-1', runId, callId: `call-${runId}`, sidechainId: `side-${runId}`, intent: 'delegate',
        backendTarget: { kind: 'backend', backendId: 'claude' }, status: 'failed', retentionPolicy,
        startedAtMs: finishedAtMs - 1, updatedAtMs: finishedAtMs, finishedAtMs,
      });
    }
    expect(await listExecutionRunMarkers()).toHaveLength(4);

    await collectEndedExecutionRunMarkers(new Map());

    expect((await listExecutionRunMarkers()).map(marker => marker.runId).sort()).toEqual(['kept-9-hours', 'one-off-5-hours']);
  });

  it('removes stale terminal execution run markers in the ended-runner retirement pass', async () => {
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
