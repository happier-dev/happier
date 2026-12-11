import * as fsPromises from 'node:fs/promises';
import { mkdir, mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const tracker = vi.hoisted(() => ({
  inFlightReaddir: 0,
  maxInFlightReaddir: 0,
  trackedPrefix: '',
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    readdir: vi.fn(async (...args: Parameters<typeof actual.readdir>) => {
      const p = String(args[0]);
      const tracked = tracker.trackedPrefix.length > 0 && p.startsWith(tracker.trackedPrefix);
      if (tracked) {
        tracker.inFlightReaddir += 1;
        tracker.maxInFlightReaddir = Math.max(tracker.maxInFlightReaddir, tracker.inFlightReaddir);
        await new Promise(resolve => setTimeout(resolve, 6));
      }
      try {
        return await actual.readdir(...args);
      } finally {
        if (tracked) tracker.inFlightReaddir -= 1;
      }
    }),
  };
});

import { ConnectedServiceMaterializedHomeCleanupScheduler } from './ConnectedServiceMaterializedHomeCleanupScheduler';

describe('ConnectedServiceMaterializedHomeCleanupScheduler scan concurrency cost contract (W88-P6 W7)', () => {
  const roots: string[] = [];
  afterEach(async () => {
    tracker.trackedPrefix = '';
    tracker.inFlightReaddir = 0;
    tracker.maxInFlightReaddir = 0;
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
  });

  it('scans isolationBaseDir agent directories and .attempts concurrently instead of nested serial loops', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-w7-cleanup-cost-'));
    roots.push(root);
    const baseDir = join(root, 'materialized');
    const isolationBaseDir = join(root, 'isolation');
    const oldDate = new Date(1_000);

    // 8 agent isolation roots with stale execution_run homes + stale attempts
    for (let i = 0; i < 8; i++) {
      const runDir = join(isolationBaseDir, `agent-${i}`, 'execution_run', `orphan-run-${i}`);
      await mkdir(runDir, { recursive: true });
      await utimes(runDir, oldDate, oldDate);
    }
    const attemptDir = join(baseDir, '.attempts', 'stale-attempt');
    await mkdir(attemptDir, { recursive: true });
    await utimes(attemptDir, oldDate, oldDate);

    tracker.trackedPrefix = isolationBaseDir;
    tracker.maxInFlightReaddir = 0;
    const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
      baseDir,
      isolationBaseDir,
      nowMs: () => 20_000,
      orphanTtlMs: 1_000,
      attemptTtlMs: 1_000,
      getLiveMaterializationKeys: () => [],
      getRetainedMaterializationKeys: async () => [],
    });

    const cleaned = await scheduler.reconcile();
    expect(cleaned.filter(c => c.cleaned)).toHaveLength(9);
    expect(tracker.maxInFlightReaddir).toBeGreaterThanOrEqual(4);
    expect(fsPromises.readdir).toHaveBeenCalled();
  });
});
