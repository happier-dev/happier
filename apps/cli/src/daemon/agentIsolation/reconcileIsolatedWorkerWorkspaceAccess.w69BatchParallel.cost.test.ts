import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const tracker = vi.hoisted(() => ({
  statActive: 0,
  statPeak: 0,
  closeActive: 0,
  closePeak: 0,
  enabled: false,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      if (!tracker.enabled) return handle;
      const origStat = handle.stat.bind(handle);
      const origClose = handle.close.bind(handle);
      handle.stat = (async (opts?: Parameters<typeof handle.stat>[0]) => {
        tracker.statActive += 1;
        tracker.statPeak = Math.max(tracker.statPeak, tracker.statActive);
        await delay(15);
        try {
          return await origStat(opts as never);
        } finally {
          tracker.statActive -= 1;
        }
      }) as typeof handle.stat;
      handle.close = (async () => {
        tracker.closeActive += 1;
        tracker.closePeak = Math.max(tracker.closePeak, tracker.closeActive);
        await delay(15);
        try {
          return await origClose();
        } finally {
          tracker.closeActive -= 1;
        }
      }) as typeof handle.close;
      return handle;
    },
  };
});

import { createIsolatedWorkerWorkspaceAccessReconciler } from './reconcileIsolatedWorkerWorkspaceAccess';

describe('W69 reconcileIsolatedWorkerWorkspaceAccess parallel batch fstat & close cost contract', () => {
  afterEach(() => {
    tracker.enabled = false;
    tracker.statActive = 0;
    tracker.statPeak = 0;
    tracker.closeActive = 0;
    tracker.closePeak = 0;
  });

  it('runs post-setfacl handle.stat and handle.close concurrently across batch items', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'w69-acl-batch-'));
    try {
      await Promise.all(
        ['f1.txt', 'f2.txt', 'f3.txt', 'f4.txt'].map((name) => writeFile(join(dir, name), 'hello\n')),
      );
      const reconciler = createIsolatedWorkerWorkspaceAccessReconciler({
        runSetfacl: async () => {},
        watchRoot: () => ({ close: () => {} }) as never,
      });

      tracker.statActive = 0;
      tracker.statPeak = 0;
      tracker.closeActive = 0;
      tracker.closePeak = 0;
      tracker.enabled = true;

      const summary = await reconciler.reconcile({
        rootPath: dir,
        snapshot: { enabled: true, memberProvisioning: 'linuxUsersV1', status: { kind: 'effective' } },
        isCustodianRequester: true,
        resolveOwnerMemberUid: async () => 65534,
      });

      expect(summary.entriesMutated).toBeGreaterThanOrEqual(4);
      // Before fix: recordItemSuccess (handle.stat) and finally handle.close ran serially in for-of loops (peak === 1).
      // After fix: batch fstat and batch close execute concurrently (peak >= 4).
      expect(tracker.statPeak).toBeGreaterThanOrEqual(4);
      expect(tracker.closePeak).toBeGreaterThanOrEqual(4);
      await reconciler.dispose();
    } finally {
      tracker.enabled = false;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
