import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration, reloadConfiguration } from '@/configuration';
import * as executionRunRegistry from './executionRunRegistry';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';

const stateEntry = (runId: string) =>
  `state-${createHash('sha256').update(JSON.stringify([runId])).digest('hex')}.sealed`;
const markerEntry = (runId: string) =>
  `run-${createHash('sha256').update(JSON.stringify([runId])).digest('hex')}.json`;

const filesystemBoundary = vi.hoisted(() => ({
  openSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['open']>) => void>(),
  readdirSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['readdir']>) => void>(),
  readFileSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['readFile']>) => void>(),
  lstatSpy: vi.fn<(...args: Parameters<typeof import('node:fs/promises')['lstat']>) => void>(),
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    watch: () => {
      const watcher = new EventEmitter() as import('node:fs').FSWatcher;
      watcher.close = () => watcher;
      watcher.ref = () => watcher;
      watcher.unref = () => watcher;
      return watcher;
    },
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      filesystemBoundary.readdirSpy(...args);
      return actual.readdir(...args);
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      filesystemBoundary.lstatSpy(...args);
      return actual.lstat(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      filesystemBoundary.openSpy(...args);
      return actual.open(...args);
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      filesystemBoundary.readFileSpy(...args);
      return actual.readFile(...args);
    },
  };
});

function buildRunState(overrides: Partial<ExecutionRunState> & Readonly<{ runId: string }>): ExecutionRunState {
  return {
    callId: `call-${overrides.runId}`,
    sidechainId: `side-${overrides.runId}`,
    sessionId: null,
    depth: 0,
    intent: 'review',
    backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    backendId: 'codex',
    instructions: 'gc-scaling-cost-contract',
    permissionMode: 'read_only',
    retentionPolicy: 'resumable',
    runClass: 'bounded',
    ioMode: 'request_response',
    status: 'succeeded',
    startedAtMs: 1_000,
    finishedAtMs: 2_000,
    ...overrides,
  };
}

function buildMarker(overrides: Readonly<{
  runId: string;
  status: 'running' | 'succeeded' | 'failed';
  retentionPolicy?: 'ephemeral' | 'resumable';
  finishedAtMs?: number;
  cleanupReceipt?: boolean;
}>) {
  return {
    pid: process.pid,
    happySessionId: null,
    runId: overrides.runId,
    callId: `call-${overrides.runId}`,
    sidechainId: `side-${overrides.runId}`,
    intent: 'review' as const,
    backendTarget: { kind: 'backend' as const, backendId: 'codex' },
    permissionMode: 'read_only',
    retentionPolicy: overrides.retentionPolicy ?? 'resumable',
    runClass: 'bounded' as const,
    ioMode: 'request_response' as const,
    status: overrides.status,
    startedAtMs: 1_000,
    updatedAtMs: overrides.finishedAtMs ?? 1_500,
    ...(overrides.finishedAtMs !== undefined ? { finishedAtMs: overrides.finishedAtMs } : {}),
    ...(overrides.cleanupReceipt
      ? {
          executionRunConnectedServicesCleanupReceiptV1: {
            v: 1 as const,
            activationId: '55555555-5555-4555-8555-555555555555',
            runKey: overrides.runId,
            agentId: 'codex',
          },
        }
      : {}),
  };
}

describe('executionRunRegistry GC & batch reconcile cost contracts', () => {
  const originalHappyHomeDir = process.env.HAPPIER_HOME_DIR;
  let happyHomeDir: string;

  beforeEach(() => {
    happyHomeDir = join(tmpdir(), `happier-exec-run-gc-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    filesystemBoundary.openSpy.mockClear();
    filesystemBoundary.readdirSpy.mockClear();
    filesystemBoundary.readFileSpy.mockClear();
    filesystemBoundary.lstatSpy.mockClear();
    reloadConfiguration();
  });

  afterEach(() => {
    if (existsSync(happyHomeDir)) {
      rmSync(happyHomeDir, { recursive: true, force: true });
    }
    if (originalHappyHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = originalHappyHomeDir;
    reloadConfiguration();
  });

  function clearFsSpies(): void {
    filesystemBoundary.openSpy.mockClear();
    filesystemBoundary.readdirSpy.mockClear();
    filesystemBoundary.readFileSpy.mockClear();
    filesystemBoundary.lstatSpy.mockClear();
  }

  function countFileReads(): Readonly<{
    total: number;
    keyOpens: number;
    keyLooks: number;
    stateOpens: number;
    markerReads: number;
  }> {
    const keyPath = configuration.deviceLocalSecretKeyFile;
    let keyOpens = 0;
    let stateOpens = 0;
    for (const [path] of filesystemBoundary.openSpy.mock.calls) {
      const target = String(path);
      if (target === keyPath) keyOpens += 1;
      else if (target.includes('state-') && target.endsWith('.sealed')) stateOpens += 1;
    }
    // This process opened the key while preparing the Runs; asking for it again only looks at the unchanged file.
    // A pass looks twice, and once more for each working Run it answers from memory; ended Runs add no look.
    const keyLooks = filesystemBoundary.lstatSpy.mock.calls.filter(([path]) => String(path) === keyPath).length;
    const markerReads = filesystemBoundary.readFileSpy.mock.calls.length;
    return { total: keyOpens + stateOpens + markerReads, keyOpens, keyLooks, stateOpens, markerReads };
  }

  for (const scale of [
    { label: 'N=10', expiredEphemeralCount: 5, retainedResumableCount: 3, activeRunningCount: 1, receiptProtectedCount: 1 },
    { label: 'N=40', expiredEphemeralCount: 20, retainedResumableCount: 15, activeRunningCount: 3, receiptProtectedCount: 2 },
  ]) {
    it(`gcExecutionRunMarkers (${scale.label}): shares 1 readdir and opens no key again, removes O(N^2) receipt scans, coalesces live-work notification, preserves expiry callbacks, and stays quiet at steady state`, async () => {
      const { expiredEphemeralCount, retainedResumableCount, activeRunningCount, receiptProtectedCount } = scale;
      const totalCount = expiredEphemeralCount + retainedResumableCount + activeRunningCount + receiptProtectedCount;

      for (let i = 0; i < expiredEphemeralCount; i += 1) {
        const runId = `gc-ephemeral-${i}`;
        await executionRunRegistry.retainExecutionRunState(buildRunState({
          runId,
          retentionPolicy: 'ephemeral',
          status: 'succeeded',
          finishedAtMs: 2_000,
        }));
        await executionRunRegistry.writeExecutionRunMarker(buildMarker({
          runId,
          retentionPolicy: 'ephemeral',
          status: 'succeeded',
          finishedAtMs: 2_000,
        }));
      }

      for (let i = 0; i < retainedResumableCount; i += 1) {
        const runId = `gc-resumable-${i}`;
        await executionRunRegistry.retainExecutionRunState(buildRunState({
          runId,
          retentionPolicy: 'resumable',
          status: 'succeeded',
          finishedAtMs: 2_000,
        }));
        await executionRunRegistry.writeExecutionRunMarker(buildMarker({
          runId,
          retentionPolicy: 'resumable',
          status: 'succeeded',
          finishedAtMs: 2_000,
        }));
      }

      for (let i = 0; i < activeRunningCount; i += 1) {
        const runId = `gc-running-${i}`;
        await executionRunRegistry.retainExecutionRunState(buildRunState({
          runId,
          retentionPolicy: 'ephemeral',
          status: 'running',
          finishedAtMs: undefined,
        }));
        await executionRunRegistry.writeExecutionRunMarker(buildMarker({
          runId,
          retentionPolicy: 'ephemeral',
          status: 'running',
        }));
      }

      for (let i = 0; i < receiptProtectedCount; i += 1) {
        const runId = `gc-receipt-${i}`;
        await executionRunRegistry.retainExecutionRunState(buildRunState({
          runId,
          retentionPolicy: 'ephemeral',
          status: 'succeeded',
          finishedAtMs: 2_000,
        }));
        await executionRunRegistry.writeExecutionRunMarker(buildMarker({
          runId,
          retentionPolicy: 'ephemeral',
          status: 'succeeded',
          finishedAtMs: 2_000,
          cleanupReceipt: true,
        }));
      }

      const producer = executionRunRegistry.createExecutionRunLiveWorkProducer();
      let liveWorkNotifications = 0;
      const unsubscribeLiveWork = producer.subscribe(() => { liveWorkNotifications += 1; });

      const expiredRunIds: string[] = [];
      const unsubscribeExpiry = executionRunRegistry.subscribeToRetainedExecutionRunExpiry((run) => {
        expiredRunIds.push(run.runId);
      });

      const originalSome = Array.prototype.some;
      let largeArraySomeCalls = 0;
      const someSpy = vi.spyOn(Array.prototype, 'some').mockImplementation(function (this: unknown[], ...args: Parameters<typeof originalSome>) {
        if (this.length >= totalCount) largeArraySomeCalls += 1;
        return originalSome.apply(this, args);
      });

      try {
        clearFsSpies();
        liveWorkNotifications = 0;
        expiredRunIds.length = 0;

        const result = await executionRunRegistry.gcExecutionRunMarkers({
          nowMs: 100_000,
          terminalTtlMs: 1_000,
          isPidAlive: () => true,
          isPidSafeHappyProcess: () => true,
        });

        const reads = countFileReads();

        // Correctness & Runtime 8206219fe29 expiry-observer parity:
        expect(result.removedRunIds).toHaveLength(expiredEphemeralCount + retainedResumableCount);
        expect(new Set(expiredRunIds)).toEqual(
          new Set(Array.from({ length: expiredEphemeralCount }, (_, i) => `gc-ephemeral-${i}`)),
        );
        const dir = join(happyHomeDir, 'tmp', 'daemon-execution-runs');
        for (let i = 0; i < expiredEphemeralCount; i += 1) {
          expect(existsSync(join(dir, stateEntry(`gc-ephemeral-${i}`)))).toBe(false);
          expect(existsSync(join(dir, markerEntry(`gc-ephemeral-${i}`)))).toBe(false);
        }
        for (let i = 0; i < retainedResumableCount; i += 1) {
          expect(existsSync(join(dir, stateEntry(`gc-resumable-${i}`)))).toBe(true);
          expect(existsSync(join(dir, markerEntry(`gc-resumable-${i}`)))).toBe(false);
        }
        for (let i = 0; i < activeRunningCount; i += 1) {
          expect(existsSync(join(dir, stateEntry(`gc-running-${i}`)))).toBe(true);
          expect(existsSync(join(dir, markerEntry(`gc-running-${i}`)))).toBe(true);
        }
        for (let i = 0; i < receiptProtectedCount; i += 1) {
          expect(existsSync(join(dir, stateEntry(`gc-receipt-${i}`)))).toBe(true);
          expect(existsSync(join(dir, markerEntry(`gc-receipt-${i}`)))).toBe(true);
        }

        // Matched real-N cost contracts (invariant across N=10 and N=40):
        expect(filesystemBoundary.readdirSpy).toHaveBeenCalledTimes(1);
        expect(reads.keyOpens).toBe(0);
        expect(reads.keyLooks).toBeLessThanOrEqual(2 + activeRunningCount);
        expect(reads.stateOpens).toBeLessThanOrEqual(totalCount + activeRunningCount + expiredEphemeralCount);
        expect(largeArraySomeCalls).toBe(0);
        expect(liveWorkNotifications).toBe(1);

        // Steady-state control (no expired runs remaining): 1 readdir, no key opened, 0 expiry/live-work churn.
        clearFsSpies();
        liveWorkNotifications = 0;
        expiredRunIds.length = 0;
        const steady = await executionRunRegistry.gcExecutionRunMarkers({
          nowMs: 100_000,
          terminalTtlMs: 1_000,
          isPidAlive: () => true,
          isPidSafeHappyProcess: () => true,
        });
        const steadyReads = countFileReads();
        expect(steady.removedRunIds).toEqual([]);
        expect(expiredRunIds).toEqual([]);
        expect(liveWorkNotifications).toBe(0);
        expect(filesystemBoundary.readdirSpy).toHaveBeenCalledTimes(1);
        expect(steadyReads.keyOpens).toBe(0);
        expect(steadyReads.keyLooks).toBeLessThanOrEqual(2 + activeRunningCount);
      } finally {
        someSpy.mockRestore();
        unsubscribeExpiry();
        unsubscribeLiveWork();
      }
    });
  }

  it('reconciles N settled runs without opening the key again, settles dead running runs, and preserves Runtime per-Run onReconciled callbacks', async () => {
    const settledCount = 40;
    for (let i = 0; i < settledCount; i += 1) {
      await executionRunRegistry.retainExecutionRunState(buildRunState({
        runId: `hist-${i}`,
        status: 'succeeded',
        finishedAtMs: 2_000 + i,
      }));
    }
    await executionRunRegistry.retainExecutionRunState(buildRunState({
      runId: 'dead-running-run',
      status: 'running',
      finishedAtMs: undefined,
    }));

    // 1. Without onReconciled: single-pass settled reads + no key opened + settles dead running run.
    clearFsSpies();
    const reconciled = await executionRunRegistry.reconcileRetainedExecutionRunRecords({
      nowMs: 10_000,
      isPidAlive: () => false,
    });
    expect(reconciled).toHaveLength(settledCount + 1);
    const deadSettled = reconciled.find(r => r.state.runId === 'dead-running-run');
    expect(deadSettled?.state.status).toBe('failed');
    expect(deadSettled?.state.error?.code).toBe('execution_run_host_lost');

    const readsWithoutCallback = countFileReads();
    expect(readsWithoutCallback.keyOpens).toBe(0);
    expect(readsWithoutCallback.keyLooks).toBeLessThanOrEqual(3);
    expect(readsWithoutCallback.stateOpens).toBeLessThanOrEqual(settledCount + 2);

    // 2. With onReconciled (Runtime 8206219fe29 recovery path): every retained record still installs
    // under per-Run serialization while sharing the opened key across the batch.
    const installedRunIds: string[] = [];
    clearFsSpies();
    const recovered = await executionRunRegistry.reconcileRetainedExecutionRunRecords({
      nowMs: 10_000,
      isPidAlive: () => false,
      onReconciled: (record) => { installedRunIds.push(record.state.runId); },
    });
    expect(recovered).toHaveLength(settledCount + 1);
    expect(installedRunIds).toHaveLength(settledCount + 1);
    const readsWithCallback = countFileReads();
    expect(readsWithCallback.keyOpens).toBe(0);
    expect(readsWithCallback.keyLooks).toBeLessThanOrEqual(2);
  });
});
