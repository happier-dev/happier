import * as fsPromises from 'node:fs/promises';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';
import { PushableAsyncIterable } from '@/utils/PushableAsyncIterable';
import { createSpawnConcurrencyGate } from '@/daemon/spawn/createSpawnConcurrencyGate';
import { createInferenceConcurrencyCoordinator } from '@/daemon/inference/inferenceConcurrencyCoordinator';
import { createMachineProcessesView } from '@/daemon/processes/view/createMachineProcessesView';
import { processRef } from '@/daemon/processes/view/processRef';
import { createLogRetentionOwner } from '@/utils/logs/logRetention';
import { pruneLogs } from '@/utils/logs/pruneLogs';
import { importConnectedServiceSessionFiles } from '@/daemon/connectedServices/stateSharing/importConnectedServiceSessionFiles';
import { ConnectedServiceMaterializedHomeCleanupScheduler } from '@/daemon/connectedServices/materialize/cleanup/ConnectedServiceMaterializedHomeCleanupScheduler';
import { normalizeMaterializationKeyForPath } from '@/daemon/connectedServices/materialize/normalizeMaterializationKeyForPath';
import { createStorageSuggestions } from '@/storage/suggestions/recognizers';
import type { StorageItemV1 } from '@happier-dev/protocol/storage/storageV1';

// Genuine OS boundary: observe real filesystem syscall counts & concurrency without mocking internals.
const fsConcurrencyState = vi.hoisted(() => ({
  lstatCalls: 0,
  lstatInFlight: 0,
  lstatPeakInFlight: 0,
  lstatDelayMs: 0,
  statInFlight: 0,
  statPeakInFlight: 0,
  statDelayMs: 0,
  readFileInFlight: 0,
  readFilePeakInFlight: 0,
  readFileDelayMs: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    lstat: vi.fn(async (...args: Parameters<typeof actual.lstat>) => {
      fsConcurrencyState.lstatCalls += 1;
      fsConcurrencyState.lstatInFlight += 1;
      fsConcurrencyState.lstatPeakInFlight = Math.max(
        fsConcurrencyState.lstatPeakInFlight,
        fsConcurrencyState.lstatInFlight,
      );
      try {
        if (fsConcurrencyState.lstatDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsConcurrencyState.lstatDelayMs));
        }
        return await actual.lstat(...args);
      } finally {
        fsConcurrencyState.lstatInFlight -= 1;
      }
    }),
    stat: vi.fn(async (...args: Parameters<typeof actual.stat>) => {
      fsConcurrencyState.statInFlight += 1;
      fsConcurrencyState.statPeakInFlight = Math.max(
        fsConcurrencyState.statPeakInFlight,
        fsConcurrencyState.statInFlight,
      );
      try {
        if (fsConcurrencyState.statDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsConcurrencyState.statDelayMs));
        }
        return await actual.stat(...args);
      } finally {
        fsConcurrencyState.statInFlight -= 1;
      }
    }),
    readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
      fsConcurrencyState.readFileInFlight += 1;
      fsConcurrencyState.readFilePeakInFlight = Math.max(
        fsConcurrencyState.readFilePeakInFlight,
        fsConcurrencyState.readFileInFlight,
      );
      try {
        if (fsConcurrencyState.readFileDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, fsConcurrencyState.readFileDelayMs));
        }
        return await actual.readFile(...args);
      } finally {
        fsConcurrencyState.readFileInFlight -= 1;
      }
    }),
  };
});

function resetFsCounters(): void {
  fsConcurrencyState.lstatCalls = 0;
  fsConcurrencyState.lstatInFlight = 0;
  fsConcurrencyState.lstatPeakInFlight = 0;
  fsConcurrencyState.lstatDelayMs = 0;
  fsConcurrencyState.statInFlight = 0;
  fsConcurrencyState.statPeakInFlight = 0;
  fsConcurrencyState.statDelayMs = 0;
  fsConcurrencyState.readFileInFlight = 0;
  fsConcurrencyState.readFilePeakInFlight = 0;
  fsConcurrencyState.readFileDelayMs = 0;
}

function countArrayMethodCalls<K extends 'shift' | 'splice' | 'find'>(
  method: K,
  predicate?: (arr: unknown[]) => boolean,
) {
  const original = Array.prototype[method];
  let count = 0;
  // Lightweight wrapper avoids tinyspy internal Array.prototype recursion.
  (Array.prototype as unknown as Record<string, unknown>)[method] = function (this: unknown[], ...args: unknown[]) {
    if (!predicate || predicate(this)) {
      count += 1;
    }
    return (original as (...a: unknown[]) => unknown).apply(this, args);
  };
  return {
    get count() {
      return count;
    },
    restore() {
      (Array.prototype as unknown as Record<string, unknown>)[method] = original;
    },
  };
}

describe('W31-V daemon queues, concurrency gates, process views, fs concurrency, and storage recognizers', () => {
  it('drains buffered PushableAsyncIterable items and waiters in FIFO order with zero Array.prototype.shift calls', async () => {
    const shiftCounter = countArrayMethodCalls('shift');
    try {
      const iterable = new PushableAsyncIterable<number>();
      const total = 500;
      for (let i = 0; i < total; i += 1) {
        iterable.push(i);
      }
      expect(iterable.queueSize).toBe(total);

      const received: number[] = [];
      for (let i = 0; i < total; i += 1) {
        const next = await iterable.next();
        expect(next.done).toBe(false);
        received.push(next.value as number);
      }
      expect(iterable.queueSize).toBe(0);
      expect(received[0]).toBe(0);
      expect(received[total - 1]).toBe(total - 1);

      const pending = Array.from({ length: 100 }, () => iterable.next());
      expect(iterable.waiterCount).toBe(100);
      for (let i = 0; i < 100; i += 1) {
        iterable.push(1000 + i);
      }
      const results = await Promise.all(pending);
      expect(results.map((r) => r.value)).toEqual(Array.from({ length: 100 }, (_, i) => 1000 + i));
      expect(iterable.waiterCount).toBe(0);

      iterable.end();
      expect(await iterable.next()).toEqual({ done: true, value: undefined });
      expect(shiftCounter.count).toBe(0);
    } finally {
      shiftCounter.restore();
    }
  });

  it('queues, aborts, and drains spawn concurrency gate waiters in FIFO order without Array shift or splice', async () => {
    const shiftCounter = countArrayMethodCalls('shift');
    const spliceCounter = countArrayMethodCalls('splice');
    try {
      const gate = createSpawnConcurrencyGate(1);
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        void gate.run(async () => {
          resolve();
          await new Promise<void>((done) => {
            releaseFirst = done;
          });
        });
      });
      await firstStarted;

      const order: number[] = [];
      const aborts: AbortController[] = [];
      const tasks: Promise<unknown>[] = [];
      for (let i = 0; i < 60; i += 1) {
        const controller = new AbortController();
        aborts.push(controller);
        tasks.push(
          gate.run(async () => {
            order.push(i);
          }, controller.signal).catch((err) => err),
        );
      }

      for (let i = 0; i < 60; i += 2) {
        aborts[i]!.abort(new Error(`cancel-${i}`));
      }

      releaseFirst();
      await Promise.all(tasks);

      expect(order).toEqual(Array.from({ length: 30 }, (_, i) => i * 2 + 1));
      expect(shiftCounter.count).toBe(0);
      expect(spliceCounter.count).toBe(0);
    } finally {
      shiftCounter.restore();
      spliceCounter.restore();
    }
  });

  it('queues, aborts, and drains inference concurrency coordinator waiters without Array shift or splice', async () => {
    const shiftCounter = countArrayMethodCalls('shift');
    const spliceCounter = countArrayMethodCalls('splice');
    try {
      const coordinator = createInferenceConcurrencyCoordinator({ perModelConcurrency: 1 });
      let releaseExclusive!: () => void;
      const exclusiveStarted = new Promise<void>((resolve) => {
        void coordinator.runLifecycleExclusive('model-a', async () => {
          resolve();
          await new Promise<void>((done) => {
            releaseExclusive = done;
          });
        });
      });
      await exclusiveStarted;

      const order: number[] = [];
      const controllers: AbortController[] = [];
      const tasks: Promise<unknown>[] = [];
      for (let i = 0; i < 40; i += 1) {
        const controller = new AbortController();
        controllers.push(controller);
        tasks.push(
          coordinator.runExclusive('model-a', async () => {
            order.push(i);
          }, { signal: controller.signal }).catch((err) => err),
        );
      }

      for (let i = 0; i < 40; i += 2) {
        controllers[i]!.abort();
      }

      releaseExclusive();
      await Promise.all(tasks);

      expect(order).toEqual(Array.from({ length: 20 }, (_, i) => i * 2 + 1));
      expect(shiftCounter.count).toBe(0);
      expect(spliceCounter.count).toBe(0);
    } finally {
      shiftCounter.restore();
      spliceCounter.restore();
    }
  });

  it('resolves createMachineProcessesView.check() in linear O(M + N) lookups instead of O(N * M) scans', async () => {
    const processCount = 150;
    const capturedAtMs = 1_700_000_000_000;
    const baseStart = { startTimeMs: 1_699_999_000_000, native: 'linux-proc:100' };

    const rawRows = Array.from({ length: processCount }, (_, index) => {
      const pid = 10_000 + index;
      const start = { startTimeMs: baseStart.startTimeMs + index, native: `linux-proc:${100 + index}` };
      return {
        pid,
        ppid: 1,
        start,
        principal: { kind: 'uid' as const, value: '1000' },
        name: `worker-${index}`,
        memory: { bytes: 4096, kind: 'rss' as const },
        cpuTimeUs: 1000,
        state: 'sleeping' as const,
        argv: ['worker', String(index)],
      };
    });

    const ownershipRows = rawRows.map((row, index) => ({
      ...row,
      level: 'proven' as const,
      owner: { kind: 'session' as const, sessionId: `sess-${index}` },
      attribution: { kind: 'direct' as const },
      evidence: [],
      chain: [],
    }));

    const view = createMachineProcessesView({
      platform: 'linux',
      selfPid: 10_000,
      bootTimeMs: 1_699_999_000_000,
      allProcessesVisible: () => true,
      requesterForOwner: () => ({ accountId: 'acc-1' }),
      processOwnershipRuntime: {
        readOwners: async () => ({
          status: 'ok' as const,
          snapshot: {
            status: 'ok' as const,
            capturedAtMs,
            logicalCpus: 4,
            rows: rawRows,
          },
          rows: ownershipRows,
          roots: [],
        }),
        readProcessMetrics: async () => ({ status: 'unavailable' as const, reason: 'read_failed' as const }),
      } as never,
      leftBehind: {
        observe: () => {},
        confirmed: () => [],
      } as never,
      machineVitals: {
        demand: () => () => {},
        subscribe: () => () => {},
        latest: () => undefined,
        host: () => undefined,
      } as never,
    });

    const refs = rawRows.map((row) => processRef(row.pid, row.start));
    const singleCounter = countArrayMethodCalls('find');
    let singleCount = 0;
    try {
      const single = await view.check(
        { machineId: 'machine-1', refs: [refs[0]!] },
        { accountId: 'acc-1', custodianAccountId: 'acc-1' },
      );
      expect(single.checks).toHaveLength(1);
      expect(single.checks[0]).toMatchObject({ present: true, identityEqual: true });
      singleCount = singleCounter.count;
    } finally {
      singleCounter.restore();
    }

    const batchCounter = countArrayMethodCalls('find');
    try {
      const result = await view.check(
        { machineId: 'machine-1', refs },
        { accountId: 'acc-1', custodianAccountId: 'acc-1' },
      );
      expect(result.checks).toHaveLength(processCount);
      expect(result.checks.every((c) => c.present && c.identityEqual)).toBe(true);
      // Previously check() ran 2-3 Array.prototype.find scans per requested ref (+298 finds for 150 refs vs 1 ref).
      // With O(M + N) Map indexing, per-ref Array.prototype.find delta is 0.
      expect(batchCounter.count - singleCount).toBe(0);
    } finally {
      batchCounter.restore();
      view.dispose();
    }
  });

  it('stats log entries with bounded concurrency and avoids duplicate lstat + visit-level file lstats', async () => {
    await withTempDir('w31v-log-retention-', async (root) => {
      const logsDir = join(root, 'logs');
      await mkdir(logsDir, { recursive: true });
      const fileCount = 24;
      const nowMs = Date.now();
      for (let i = 0; i < fileCount; i += 1) {
        const name = `2026-06-30-10-00-${String(i).padStart(2, '0')}-pid-${1000 + i}.log`;
        const filePath = join(logsDir, name);
        await writeFile(filePath, `log-${i}\n`, 'utf8');
        await utimes(filePath, 100, 100);
      }

      resetFsCounters();
      fsConcurrencyState.lstatDelayMs = 5;
      const pruneResult = await pruneLogs({
        dir: logsDir,
        suffix: '.log',
        olderThanMs: 0,
      });
      expect(pruneResult.pruned).toBe(0);
      expect(fsConcurrencyState.lstatPeakInFlight).toBeGreaterThan(1);
      expect(fsConcurrencyState.lstatPeakInFlight).toBeLessThanOrEqual(8);
      expect(fsConcurrencyState.lstatCalls).toBe(fileCount);

      resetFsCounters();
      const owner = createLogRetentionOwner({
        happyHomeDir: root,
        currentLogPaths: () => [],
        env: {},
        onError: () => {},
      });
      await owner.run(null, nowMs);
      expect(fsConcurrencyState.lstatCalls).toBeLessThanOrEqual(fileCount * 2);
    });
  });

  it('imports connected-service session files with bounded concurrency and zero BFS queue.shift calls', async () => {
    await withTempDir('w31v-import-session-files-', async (root) => {
      const sourceRoot = join(root, 'source');
      const destinationRoot = join(root, 'destination');
      await mkdir(destinationRoot, { recursive: true });
      const fileCount = 16;
      for (let i = 0; i < fileCount; i += 1) {
        const sub = join(sourceRoot, `dir-${String(i).padStart(2, '0')}`);
        await mkdir(sub, { recursive: true });
        await writeFile(join(sub, 'session.jsonl'), `{"idx":${i}}\n`, 'utf8');
      }

      resetFsCounters();
      fsConcurrencyState.readFileDelayMs = 5;
      // Scope shift counter to BFS directory queue entries under sourceRoot (excluding Node fs internals).
      const bfsShiftCounter = countArrayMethodCalls(
        'shift',
        (arr) => typeof arr[0] === 'string' && arr[0].startsWith(sourceRoot),
      );
      try {
        const result = await importConnectedServiceSessionFiles({
          roots: [{ sourceRoot, destinationRoot }],
        });
        expect(result.imported).toBe(fileCount);
        expect(result.details.map((d) => d.relativePath)).toEqual(
          Array.from({ length: fileCount }, (_, i) => `dir-${String(i).padStart(2, '0')}/session.jsonl`),
        );
        expect(bfsShiftCounter.count).toBe(0);
        expect(fsConcurrencyState.readFilePeakInFlight).toBeGreaterThan(1);
        expect(fsConcurrencyState.readFilePeakInFlight).toBeLessThanOrEqual(8);
      } finally {
        bfsShiftCounter.restore();
        resetFsCounters();
      }
    });
  });

  it('stats stale materialized-home cleanup targets with bounded concurrency instead of serially', async () => {
    await withTempDir('w31v-materialized-cleanup-', async (root) => {
      const baseDir = join(root, 'materialized');
      const attemptsRoot = join(baseDir, '.attempts');
      await mkdir(attemptsRoot, { recursive: true });

      const count = 16;
      for (let i = 0; i < count; i += 1) {
        const identityDir = join(baseDir, normalizeMaterializationKeyForPath(`stale-id-${i}`));
        await mkdir(identityDir, { recursive: true });
        await utimes(identityDir, 1, 1);
        const attemptDir = join(attemptsRoot, `stale-attempt-${i}`);
        await mkdir(attemptDir, { recursive: true });
        await utimes(attemptDir, 1, 1);
      }

      resetFsCounters();
      fsConcurrencyState.statDelayMs = 5;
      try {
        const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
          baseDir,
          nowMs: () => 10_000,
          orphanTtlMs: 1_000,
          attemptTtlMs: 1_000,
          getLiveMaterializationKeys: () => [],
          getRetainedMaterializationKeys: async () => ({ status: 'unavailable' }),
        });

        const results = await scheduler.cleanupPendingMaterializedHomes();
        expect(results.filter((r) => r.targetKind === 'attempt_root' && r.cleaned)).toHaveLength(count);
        expect(fsConcurrencyState.statPeakInFlight).toBeGreaterThan(1);
        // Homes and attempts are two lists read side by side since 361b0b2a68f, eight at a time each.
        expect(fsConcurrencyState.statPeakInFlight).toBeLessThanOrEqual(16);
      } finally {
        resetFsCounters();
      }
    });
  });

  it('avoids O(C * N) storagePathContains scans across catalog items and folder candidates in createStorageSuggestions.list()', async () => {
    await withTempDir('w31v-storage-suggestions-', async (home) => {
      const now = Date.now();
      const size = { allocatedBytes: 4096, freesBytes: 4096, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false };
      const catalogCount = 40;
      const folderCount = 40;

      const catalog: StorageItemV1[] = Array.from({ length: catalogCount }, (_, i) => ({
        itemId: `cat-${i}`,
        path: join(home, `cat-${i}`),
        title: `Cache ${i}`,
        kind: 'category-item',
        categoryId: 'caches',
        size,
        verdict: 'safe',
        reason: { code: 'reinstalls' },
        evidence: ['managed_cache_root'],
        collectable: true,
      }));
      await Promise.all(catalog.map((item) => mkdir(item.path, { recursive: true })));

      const scanFolders = Array.from({ length: folderCount }, (_, i) => join(home, 'projects', `non-empty-${i}`));
      await Promise.all(scanFolders.map(async (dir) => {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'keep.txt'), 'data');
      }));

      const candidates = scanFolders.map((path) => ({
        path,
        kind: 'folder' as const,
        size,
        lastChangedAt: now,
      }));

      const suggestions = createStorageSuggestions({
        readCatalogItems: async () => catalog,
        readProtectionFacts: () => ({ homeDir: home }),
        now: () => now,
        readCompletedScan: async () => ({ status: 'complete', scope: 'whole-disk', candidates }),
      });

      const { Session } = await import('node:inspector');
      const profiler = new Session();
      profiler.connect();
      const post = (method: string, params: Record<string, unknown> = {}) =>
        new Promise<void>((done, fail) => profiler.post(method, params, (err) => (err ? fail(err) : done())));

      try {
        await post('Profiler.enable');
        await post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
        const result = await suggestions.list({ callerKind: 'person' });
        const coverage = await new Promise<import('node:inspector').Profiler.TakePreciseCoverageReturnType>((done, fail) =>
          profiler.post('Profiler.takePreciseCoverage', (err, value) => (err ? fail(err) : done(value))),
        );
        expect(result.items).toHaveLength(catalogCount);

        const containment = coverage.result
          .filter((script) => script.url.endsWith('/storage/storagePath.ts'))
          .flatMap((script) => script.functions)
          .find((fn) => fn.functionName === 'storagePathContains');

        const count = containment?.ranges[0]?.count ?? 0;
        expect(count).toBeLessThan(catalogCount * 4);
      } finally {
        await post('Profiler.stopPreciseCoverage');
        profiler.disconnect();
      }
    });
  });
});

void fsPromises;
