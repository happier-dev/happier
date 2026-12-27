import { describe, expect, it, vi } from 'vitest';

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
