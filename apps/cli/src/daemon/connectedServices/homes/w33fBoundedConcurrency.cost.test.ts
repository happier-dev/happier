import { mkdir } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';

import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { ConnectedServiceGroupHomeCleanupScheduler } from './ConnectedServiceGroupHomeCleanupScheduler';
import { resolveConnectedServiceGroupHomeDir } from './resolveConnectedServiceHomeDir';
import { collectLinuxDescendantTargets } from '@/daemon/agentIsolation/agentLaunchShim';

function createConcurrencyBarrier(expectedBatchSize: number) {
  let active = 0;
  let peak = 0;
  let totalStarted = 0;
  let releaseBarrier: (() => void) | null = null;
  let barrierPromise: Promise<void> | null = null;

  const resetBarrier = () => {
    barrierPromise = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
  };
  resetBarrier();

  return {
    get peak(): number {
      return peak;
    },
    get totalStarted(): number {
      return totalStarted;
    },
    async enter<T>(work: () => T): Promise<T> {
      active += 1;
      totalStarted += 1;
      if (active > peak) peak = active;
      const currentBarrier = barrierPromise!;
      if (active >= expectedBatchSize) {
        releaseBarrier?.();
      } else {
        // Yield macrotask so concurrent workers can enter before releasing if serial.
        await Promise.race([
          currentBarrier,
          new Promise<void>((resolve) => setTimeout(resolve, 25)),
        ]);
      }
      try {
        return work();
      } finally {
        active -= 1;
      }
    },
  };
}

describe('W33-F bounded concurrency cost contracts', () => {
  it('ConnectedServiceGroupHomeCleanupScheduler reconciles deleted group homes with bounded concurrency and deterministic order', async () => {
    const root = await createTempDir('happier-w33f-group-reconcile-');
    try {
      const groupIds = Array.from({ length: 12 }, (_, idx) => `group-${String(idx).padStart(2, '0')}`);
      const expectedPaths = groupIds.map((groupId) =>
        resolveConnectedServiceGroupHomeDir({
          activeServerDir: root,
          serviceId: 'openai-codex',
          groupId,
          agentId: 'codex',
        }),
      );
      await Promise.all(expectedPaths.map((dir) => mkdir(dir, { recursive: true })));

      const authorityBarrier = createConcurrencyBarrier(4);
      const removeBarrier = createConcurrencyBarrier(4);
      const removedPaths: string[] = [];

      const scheduler = new ConnectedServiceGroupHomeCleanupScheduler({
        activeServerDir: root,
        hasLiveTarget: () => false,
        resolveGroupDeletionAuthority: async () =>
          authorityBarrier.enter(() => ({ status: 'deleted' as const })),
        removePath: async (targetPath) =>
          removeBarrier.enter(() => {
            removedPaths.push(targetPath);
          }),
      });

      const results = await scheduler.reconcileDeletedGroupHomes({});

      expect(results).toHaveLength(12);
      expect(results.map((r) => r.path)).toEqual(expectedPaths);
      expect(removedPaths).toHaveLength(12);
      expect(authorityBarrier.peak).toBeGreaterThanOrEqual(4);
      expect(authorityBarrier.peak).toBeLessThanOrEqual(8);
      expect(removeBarrier.peak).toBeGreaterThanOrEqual(4);
      expect(removeBarrier.peak).toBeLessThanOrEqual(8);
    } finally {
      await removeTempDir(root);
    }
  });

  it('ConnectedServiceGroupHomeCleanupScheduler cleans pending group homes with bounded concurrency and deterministic order', async () => {
    const root = await createTempDir('happier-w33f-group-pending-');
    try {
      const groupIds = Array.from({ length: 12 }, (_, idx) => `pending-${String(idx).padStart(2, '0')}`);
      let live = true;
      const authorityBarrier = createConcurrencyBarrier(4);
      const removeBarrier = createConcurrencyBarrier(4);

      const scheduler = new ConnectedServiceGroupHomeCleanupScheduler({
        activeServerDir: root,
        hasLiveTarget: () => live,
        resolveGroupDeletionAuthority: async () =>
          authorityBarrier.enter(() => ({ status: 'deleted' as const })),
        removePath: async () => removeBarrier.enter(() => undefined),
      });

      const expectedPaths: string[] = [];
      for (const groupId of groupIds) {
        const res = await scheduler.scheduleDeletedGroupCleanup({
          serviceId: 'openai-codex',
          groupId,
          agentId: 'codex',
        });
        expectedPaths.push(res.path);
      }

      live = false;
      const cleaned = await scheduler.cleanupPendingDeletedGroupHomes();

      expect(cleaned.map((entry) => entry.path)).toEqual(expectedPaths);
      expect(authorityBarrier.peak).toBeGreaterThanOrEqual(4);
      expect(authorityBarrier.peak).toBeLessThanOrEqual(8);
      expect(removeBarrier.peak).toBeGreaterThanOrEqual(4);
      expect(removeBarrier.peak).toBeLessThanOrEqual(8);
    } finally {
      await removeTempDir(root);
    }
  });

  it('collectLinuxDescendantTargets reads procfs thread children and stat entries with bounded concurrency in deterministic reversed BFS order', async () => {
    const rootPid = 1000;
    const childPids = Array.from({ length: 12 }, (_, idx) => 2000 + idx);
    const threadIds = Array.from({ length: 12 }, (_, idx) => String(1000 + idx));

    const childrenBarrier = createConcurrencyBarrier(4);
    const statBarrier = createConcurrencyBarrier(4);

    const targets = await collectLinuxDescendantTargets(rootPid, {
      readDir: async (path) => {
        if (path === `/proc/${rootPid}/task`) return threadIds;
        if (childPids.some((pid) => path === `/proc/${pid}/task`)) return [];
        return [];
      },
      readText: async (path) => {
        const childMatch = /^\/proc\/1000\/task\/(\d+)\/children$/u.exec(path);
        if (childMatch) {
          const idx = Number(childMatch[1]) - 1000;
          return childrenBarrier.enter(() => String(childPids[idx]!));
        }
        const statMatch = /^\/proc\/(\d+)\/stat$/u.exec(path);
        if (statMatch) {
          const pid = Number(statMatch[1]);
          return statBarrier.enter(() => `${pid} (worker) S 1000 1000 1000 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 ${5000 + pid} 0 0`);
        }
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
    });

    expect(targets.map((t) => t.pid)).toEqual([...childPids].reverse());
    expect(childrenBarrier.peak).toBeGreaterThanOrEqual(4);
    expect(childrenBarrier.peak).toBeLessThanOrEqual(8);
    expect(statBarrier.peak).toBeGreaterThanOrEqual(4);
    expect(statBarrier.peak).toBeLessThanOrEqual(8);
    vi.restoreAllMocks();
  });
});
