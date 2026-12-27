import { mkdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { normalizeMaterializationKeyForPath } from '../normalizeMaterializationKeyForPath';
import { ConnectedServiceMaterializedHomeCleanupScheduler } from './ConnectedServiceMaterializedHomeCleanupScheduler';

async function expectExists(path: string): Promise<void> {
  await expect(stat(path)).resolves.toBeTruthy();
}

async function expectMissing(path: string): Promise<void> {
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
}

async function createIdentityRoot(baseDir: string, materializationKey: string, agentId = 'codex'): Promise<string> {
  const root = join(baseDir, normalizeMaterializationKeyForPath(materializationKey));
  await mkdir(join(root, agentId), { recursive: true });
  return root;
}

async function touchOld(path: string, mtimeMs: number): Promise<void> {
  const date = new Date(mtimeMs);
  await utimes(path, date, date);
}

describe('ConnectedServiceMaterializedHomeCleanupScheduler', () => {
  it('shares one follow-up census across runner exits during startup cleanup', async () => {
    const root = await createTempDir('happier-home-cleanup-burst-');
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const baseDir = join(root, 'materialized');
      await createIdentityRoot(baseDir, 'retained');
      let censuses = 0;
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: async () => {
          censuses++;
          if (censuses === 1) {
            started.resolve();
            await release.promise;
          }
          return ['retained'];
        },
        sanitizeRetainedMaterializedHome: async () => {},
      });
      const startup = scheduler.reconcile();
      await started.promise;
      const lateOrphan = await createIdentityRoot(baseDir, 'late-orphan');
      await touchOld(lateOrphan, 1_000);
      const exits = Array.from({ length: 32 }, () => scheduler.cleanupPendingMaterializedHomes());
      release.resolve();
      await Promise.all([startup, ...exits]);
      await expectMissing(lateOrphan);
      // Startup census, one exit census, and the existing pre-removal authority check.
      expect(censuses).toBe(3);
    } finally {
      release.resolve();
      await removeTempDir(root);
    }
  });

  it('cleans abandoned attempts without reading Session retention when no identity homes exist', async () => {
    const root = await createTempDir('happier-attempt-only-cleanup-');
    try {
      const baseDir = join(root, 'materialized');
      const attempt = join(baseDir, '.attempts', 'stale-attempt');
      await mkdir(attempt, { recursive: true });
      await touchOld(attempt, 1_000);
      const readRetained = vi.fn(async () => ['other-session-home']);
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        isolationBaseDir: join(root, 'isolation'),
        nowMs: () => 10_000,
        attemptTtlMs: 1_000,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: readRetained,
      });
      await scheduler.reconcile();
      await expectMissing(attempt);
      expect(readRetained).not.toHaveBeenCalled();
      await scheduler.cleanupPendingMaterializedHomes();
      expect(readRetained).not.toHaveBeenCalled();
    } finally { await removeTempDir(root); }
  });

  it('removes empty old folders without Session deletion authority and never one that holds or may soon hold a home', async () => {
    const root = await createTempDir('happier-empty-home-cleanup-');
    try {
      const baseDir = join(root, 'materialized');
      const emptyRoot = (key: string) => join(baseDir, normalizeMaterializationKeyForPath(key));
      const old = emptyRoot('old-empty');
      const fresh = emptyRoot('fresh-empty');
      await mkdir(old, { recursive: true });
      await mkdir(fresh);
      const readRetained = vi.fn(async () => ({ status: 'unavailable' as const }));
      const removePath = vi.fn<typeof rm>(rm);
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir, nowMs: () => 10_000, orphanTtlMs: 1_000, removePath,
        getLiveMaterializationKeys: () => [], getRetainedMaterializationKeys: readRetained,
      });
      await touchOld(old, 1_000);
      await touchOld(fresh, 9_500);
      await scheduler.cleanupPendingMaterializedHomes();
      await expectMissing(old);
      await expectExists(fresh);
      // An empty folder proves nothing about a Session, so no Session page is read for it.
      expect(readRetained).not.toHaveBeenCalled();
      const filled = await createIdentityRoot(baseDir, 'old-filled');
      await touchOld(filled, 1_000);
      await scheduler.cleanupPendingMaterializedHomes();
      await expectExists(join(filled, 'codex'));
      expect(removePath).not.toHaveBeenCalled();
    } finally { await removeTempDir(root); }
  });

  it('does not apply custodian Session deletion authority to the requester Account namespace', async () => {
    const root = await createTempDir('happier-requester-home-cleanup-');
    try {
      const baseDir = join(root, 'materialized');
      const namespace = join(baseDir, 'requester-accounts');
      // Even a requester home awaiting its first rollout belongs to another
      // Account. A complete custodian inventory cannot prove it unreferenced.
      const requesterHome = await createIdentityRoot(join(namespace, 'account-requester'), 'csm_requester');
      await writeFile(join(requesterHome, 'codex', 'auth.json'), '{}');
      const orphan = await createIdentityRoot(baseDir, 'csm_custodian-orphan');
      const attempt = join(baseDir, '.attempts', 'stale-attempt');
      await mkdir(attempt, { recursive: true });
      for (const path of [namespace, orphan, attempt]) await touchOld(path, 1_000);
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir, nowMs: () => 10_000, orphanTtlMs: 1_000, attemptTtlMs: 1_000,
        getLiveMaterializationKeys: () => [], getRetainedMaterializationKeys: async () => [],
      });
      await scheduler.reconcile();
      await scheduler.cleanupPendingMaterializedHomes();
      await expectExists(requesterHome);
      await expectMissing(orphan);
      await expectMissing(attempt);
    } finally { await removeTempDir(root); }
  });

  it('preserves local transcripts and declared resume state but reclaims homes with only shared symlinks', async () => {
    const root = await createTempDir('happier-home-local-state-');
    try {
      const baseDir = join(root, 'materialized');
      const codex = await createIdentityRoot(baseDir, 'local-codex');
      const claude = await createIdentityRoot(baseDir, 'local-claude', 'happier.agent.claude/claude');
      const declared = await createIdentityRoot(baseDir, 'declared-state', 'other');
      const shared = await createIdentityRoot(baseDir, 'shared-only');
      const outside = join(root, 'shared-sessions');
      await mkdir(outside);
      await writeFile(join(outside, 'rollout.jsonl'), '{}');
      await mkdir(join(codex, 'codex', 'sessions'));
      await writeFile(join(codex, 'codex', 'sessions', 'rollout.jsonl'), '{}');
      await mkdir(join(claude, 'happier.agent.claude', 'claude', 'projects'));
      await writeFile(join(claude, 'happier.agent.claude', 'claude', 'projects', 'session.jsonl'), '{}');
      await writeFile(join(declared, 'other', '.happier-state-sharing.json'), JSON.stringify({
        v: 1, stateEntries: ['native.db'], effectiveStateMode: 'isolated',
      }));
      await writeFile(join(declared, 'other', 'native.db'), 'resume state');
      await symlink(outside, join(shared, 'codex', 'sessions'), 'dir');
      const isolationBaseDir = join(root, 'isolation');
      const isolated = join(isolationBaseDir, 'codex', 'execution_run', 'local-isolated');
      await mkdir(join(isolated, 'xdg', 'state'), { recursive: true });
      await writeFile(join(isolated, 'xdg', 'state', 'native.db'), 'resume state');
      for (const home of [codex, claude, declared, shared, isolated]) await touchOld(home, 1_000);
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir, isolationBaseDir, nowMs: () => 10_000, orphanTtlMs: 1_000,
        getLiveMaterializationKeys: () => [], getRetainedMaterializationKeys: async () => [],
      });
      await scheduler.reconcile();
      for (const home of [codex, claude, declared, isolated]) await expectExists(home);
      await expectMissing(shared);
      await expectExists(outside);
    } finally { await removeTempDir(root); }
  });

  it('reclaims orphan execution-run isolation homes through the same retention sweep', async () => {
    const root = await createTempDir('happier-isolation-home-cleanup-');
    try {
      const isolationBaseDir = join(root, 'isolation');
      const retained = join(isolationBaseDir, 'codex', 'execution_run', 'retained-run');
      const orphan = join(isolationBaseDir, 'happier.agent.pi', 'pi', 'execution_run', 'orphan-run');
      const unknownScope = join(isolationBaseDir, 'claude', 'session', 'unknown');
      for (const home of [retained, orphan, unknownScope]) {
        await mkdir(home, { recursive: true });
        await touchOld(home, 1_000);
      }
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir: join(root, 'materialized'), isolationBaseDir,
        nowMs: () => 10_000, orphanTtlMs: 1_000,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: async () => ['retained-run'],
      });
      await scheduler.reconcile();
      await expectMissing(orphan);
      await expectExists(retained);
      await expectExists(unknownScope);
    } finally { await removeTempDir(root); }
  });

  it('keeps isolation homes when retention is unknown or their scope escapes through a symlink', async () => {
    const root = await createTempDir('happier-isolation-home-cleanup-safety-');
    const outside = await createTempDir('happier-isolation-home-outside-');
    try {
      const isolationBaseDir = join(root, 'isolation');
      const orphan = join(isolationBaseDir, 'pi', 'execution_run', 'orphan');
      await mkdir(orphan, { recursive: true });
      await touchOld(orphan, 1_000);
      const createScheduler = (available: boolean) => new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir: join(root, 'materialized'), isolationBaseDir,
        nowMs: () => 10_000, orphanTtlMs: 1_000,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: async () => available ? [] : { status: 'unavailable' },
      });
      await createScheduler(false).reconcile();
      await expectExists(orphan);
      const outsideHome = join(outside, 'native-state');
      await mkdir(outsideHome);
      await touchOld(outsideHome, 1_000);
      await mkdir(join(isolationBaseDir, 'codex'), { recursive: true });
      await symlink(outside, join(isolationBaseDir, 'codex', 'execution_run'), 'dir');
      await createScheduler(true).reconcile();
      await expectMissing(orphan);
      await expectExists(outsideHome);
    } finally { await removeTempDir(root); await removeTempDir(outside); }
  });

  it('retains live and resumable identity roots while pruning stale orphan roots and attempts', async () => {
    const root = await createTempDir('happier-materialized-home-cleanup-');
    try {
      const baseDir = join(root, 'materialized');
      const liveRoot = await createIdentityRoot(baseDir, 'live-identity', 'codex');
      const resumableRoot = await createIdentityRoot(baseDir, 'resumable-identity', 'gemini');
      const staleOrphanRoot = await createIdentityRoot(baseDir, 'stale-orphan', 'opencode');
      const recentOrphanRoot = await createIdentityRoot(baseDir, 'recent-orphan', 'claude');
      const attemptsRoot = join(baseDir, '.attempts');
      const staleAttempt = join(attemptsRoot, 'stale-attempt');
      const recentAttempt = join(attemptsRoot, 'recent-attempt');
      await mkdir(staleAttempt, { recursive: true });
      await mkdir(recentAttempt, { recursive: true });
      await touchOld(staleOrphanRoot, 1_000);
      await touchOld(recentOrphanRoot, 9_500);
      await touchOld(staleAttempt, 1_000);
      await touchOld(recentAttempt, 9_500);

      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 5_000,
        attemptTtlMs: 1_000,
        getLiveMaterializationKeys: () => ['live-identity'],
        getRetainedMaterializationKeys: async () => ['resumable-identity'],
      });

      await expect(scheduler.reconcile()).resolves.toEqual(expect.arrayContaining([
        expect.objectContaining({ path: staleOrphanRoot, cleaned: true, targetKind: 'identity_root' }),
        expect.objectContaining({ path: staleAttempt, cleaned: true, targetKind: 'attempt_root' }),
      ]));
      await expectExists(liveRoot);
      await expectExists(resumableRoot);
      await expectMissing(staleOrphanRoot);
      await expectExists(recentOrphanRoot);
      await expectMissing(staleAttempt);
      await expectExists(recentAttempt);
    } finally {
      await removeTempDir(root);
    }
  });

  it('reclaims an eligible root after more than three failed reconciliation passes', async () => {
    const root = await createTempDir('happier-materialized-home-cleanup-retry-');
    try {
      const baseDir = join(root, 'materialized');
      const orphanRoot = await createIdentityRoot(baseDir, 'busy-orphan', 'codex');
      await touchOld(orphanRoot, 1_000);
      let failures = 4;
      const removePath = vi.fn<typeof rm>(async (path, options) => {
        if (failures-- > 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        await rm(path, options);
      });
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000,
        attemptTtlMs: 1_000,
        removePath,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: async () => [],
      });

      for (let pass = 0; pass < 4; pass += 1) {
        await expect(scheduler.reconcile()).rejects.toMatchObject({ code: 'EBUSY' });
      }
      await expect(scheduler.reconcile()).resolves.toEqual([
        expect.objectContaining({
          path: orphanRoot,
          cleaned: true,
          targetKind: 'identity_root',
        }),
      ]);

      expect(removePath).toHaveBeenCalledTimes(5);
      await expectMissing(orphanRoot);
      await expect(scheduler.reconcile()).resolves.toEqual([]);
      expect(removePath).toHaveBeenCalledTimes(5);
    } finally {
      await removeTempDir(root);
    }
  });

  it('reports the default five-second timeout while the underlying deletion can still complete', async () => {
    const root = await createTempDir('happier-materialized-home-cleanup-timeout-');
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let deletion: Promise<void> | undefined;
    try {
      const baseDir = join(root, 'materialized');
      const orphanRoot = await createIdentityRoot(baseDir, 'hung-orphan', 'codex');
      await touchOld(orphanRoot, 1_000);
      const removePath = vi.fn<typeof rm>((path, options) => {
        deletion = held.then(async () => { await rm(path, options); });
        return deletion;
      });
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000,
        attemptTtlMs: 1_000,
        removePath,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: async () => [],
      });

      await expect(scheduler.reconcile()).rejects.toMatchObject({
        code: 'ETIMEDOUT',
        operation: 'rm',
        path: orphanRoot,
        timeoutMs: 5_000,
      });
      await expectExists(orphanRoot);
      release();
      await deletion;
      await expectMissing(orphanRoot);
      await expect(scheduler.reconcile()).resolves.toEqual([]);
      expect(removePath).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await deletion;
      await removeTempDir(root);
    }
  });

  it('checks references again only for homes without local resume state', async () => {
    const root = await createTempDir('happier-materialized-home-cleanup-race-');
    try {
      const baseDir = join(root, 'materialized');
      const materializationKey = 'race-retained';
      const retainedRoot = await createIdentityRoot(baseDir, materializationKey, 'codex');
      const resumableRoots = await Promise.all(['resumable-a', 'resumable-b'].map(async key => {
        const root = await createIdentityRoot(baseDir, key, 'codex');
        await mkdir(join(root, 'codex', 'sessions'));
        await writeFile(join(root, 'codex', 'sessions', 'rollout.jsonl'), '{}');
        return root;
      }));
      for (const root of [retainedRoot, ...resumableRoots]) await touchOld(root, 1_000);
      const removePath = vi.fn(async () => undefined);
      const retainedReads = vi
        .fn<() => Promise<Iterable<string>>>()
        .mockResolvedValueOnce([])
        .mockResolvedValue([materializationKey]);
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000,
        attemptTtlMs: 1_000,
        removePath,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: retainedReads,
      });

      const outcomes = await scheduler.reconcile();
      expect(outcomes).toEqual(expect.arrayContaining([
        expect.objectContaining({
          path: retainedRoot,
          cleaned: false,
          retained: true,
          targetKind: 'identity_root',
        }),
      ]));

      expect(retainedReads).toHaveBeenCalledTimes(2);
      expect(removePath).not.toHaveBeenCalled();
      for (const path of [retainedRoot, ...resumableRoots]) await expectExists(path);
    } finally {
      await removeTempDir(root);
    }
  });

  it('skips identity-root deletion when retained-session scan is unavailable', async () => {
    const root = await createTempDir('happier-materialized-home-cleanup-retained-unavailable-');
    try {
      const baseDir = join(root, 'materialized');
      const orphanRoot = await createIdentityRoot(baseDir, 'possibly-resumable', 'codex');
      const attemptsRoot = join(baseDir, '.attempts');
      const staleAttempt = join(attemptsRoot, 'stale-attempt');
      await mkdir(staleAttempt, { recursive: true });
      await touchOld(orphanRoot, 1_000);
      await touchOld(staleAttempt, 1_000);
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000,
        attemptTtlMs: 1_000,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: async () => ({ status: 'unavailable' }),
      });

      await expect(scheduler.reconcile()).resolves.toEqual([
        expect.objectContaining({ path: staleAttempt, cleaned: true, targetKind: 'attempt_root' }),
      ]);
      await expectExists(orphanRoot);
      await expectMissing(staleAttempt);
    } finally {
      await removeTempDir(root);
    }
  });

  it('sanitizes only stopped retained homes at daemon start, never a live home or on an exit tick', async () => {
    const root = await createTempDir('happier-materialized-home-cleanup-retained-sanitizer-');
    try {
      const baseDir = join(root, 'materialized');
      const liveRoot = await createIdentityRoot(baseDir, 'live-home', 'claude');
      const retainedRoot = await createIdentityRoot(baseDir, 'retained-home', 'claude');
      const requesterNamespace = join(baseDir, 'requester-accounts', 'account-guest');
      const stoppedGuestRoot = await createIdentityRoot(requesterNamespace, 'csm_guest-stopped');
      const liveGuestRoot = await createIdentityRoot(requesterNamespace, 'csm_guest-live');

      const sanitizedHomeRoots: string[] = [];
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000,
        attemptTtlMs: 1_000,
        getLiveMaterializationKeys: () => ['live-home', 'csm_guest-live'],
        getRetainedMaterializationKeys: async () => ['retained-home'],
        sanitizeRetainedMaterializedHome: async (homeRootDir) => {
          sanitizedHomeRoots.push(homeRootDir);
        },
      });

      await expect(scheduler.reconcile()).resolves.toEqual([]);
      expect(sanitizedHomeRoots.sort()).toEqual([retainedRoot, stoppedGuestRoot].sort());
      for (const path of [liveRoot, retainedRoot, stoppedGuestRoot, liveGuestRoot]) await expectExists(path);
      sanitizedHomeRoots.length = 0;
      // A runner exit sanitizes only the home it just stopped (exit owner), never the whole store.
      await expect(scheduler.cleanupPendingMaterializedHomes()).resolves.toEqual([]);
      expect(sanitizedHomeRoots).toEqual([]);
    } finally {
      await removeTempDir(root);
    }
  });

  it.each(['identity-root', 'requester-accounts'] as const)('never sanitizes through a symlinked %s at daemon start', async link => {
    const root = await createTempDir('happier-materialized-home-cleanup-sanitizer-link-');
    try {
      const baseDir = join(root, 'materialized');
      const outside = join(root, 'outside');
      await mkdir(join(outside, 'account-guest', normalizeMaterializationKeyForPath('csm_guest'), 'codex'), { recursive: true });
      await mkdir(baseDir, { recursive: true });
      if (link === 'identity-root') {
        await symlink(outside, join(baseDir, normalizeMaterializationKeyForPath('retained-home')), 'dir');
      } else {
        await symlink(outside, join(baseDir, 'requester-accounts'), 'dir');
      }
      const sanitizedHomeRoots: string[] = [];
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000_000,
        attemptTtlMs: 1_000_000,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: async () => ['retained-home'],
        sanitizeRetainedMaterializedHome: async (homeRootDir) => {
          sanitizedHomeRoots.push(homeRootDir);
        },
      });
      await scheduler.reconcile();
      expect(sanitizedHomeRoots).toEqual([]);
    } finally {
      await removeTempDir(root);
    }
  });

  it('does not sanitize a home whose Session became live after the start pass read its live set', async () => {
    const root = await createTempDir('happier-materialized-home-cleanup-resumed-');
    try {
      const baseDir = join(root, 'materialized');
      await createIdentityRoot(baseDir, 'resumed-home');
      const guestRoot = await createIdentityRoot(join(baseDir, 'requester-accounts', 'account-guest'), 'csm_guest-resumed');
      let liveReads = 0;
      const sanitizedHomeRoots: string[] = [];
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000_000,
        attemptTtlMs: 1_000_000,
        // Both Sessions resume right after the pass took its first live set.
        getLiveMaterializationKeys: () => (liveReads++ === 0 ? [] : ['resumed-home', 'csm_guest-resumed']),
        getRetainedMaterializationKeys: async () => ['resumed-home'],
        sanitizeRetainedMaterializedHome: async (homeRootDir) => {
          sanitizedHomeRoots.push(homeRootDir);
        },
      });
      await scheduler.reconcile();
      expect(sanitizedHomeRoots).toEqual([]);
      await expectExists(guestRoot);
    } finally {
      await removeTempDir(root);
    }
  });

  it('never invokes a retained-home sanitizer when none is contributed', async () => {
    const root = await createTempDir('happier-materialized-home-cleanup-no-sanitizer-');
    try {
      const baseDir = join(root, 'materialized');
      const materializationKey = 'live-home';
      await createIdentityRoot(baseDir, materializationKey, 'claude');
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000,
        attemptTtlMs: 1_000,
        getLiveMaterializationKeys: () => [materializationKey],
        getRetainedMaterializationKeys: async () => [],
      });
      await expect(scheduler.reconcile()).resolves.toEqual([]);
    } finally {
      await removeTempDir(root);
    }
  });

  it('does not delete a root that is replaced by a symlink before deletion', async () => {
    const root = await createTempDir('happier-materialized-home-cleanup-symlink-');
    const outside = await createTempDir('happier-materialized-home-cleanup-outside-');
    try {
      const baseDir = join(root, 'materialized');
      const materializationKey = 'symlink-race';
      const targetRoot = await createIdentityRoot(baseDir, materializationKey, 'codex');
      await touchOld(targetRoot, 1_000);
      const removePath = vi.fn(async () => undefined);
      const retainedReads = vi.fn(async () => {
        if (retainedReads.mock.calls.length === 2) {
          await rm(targetRoot, { recursive: true, force: true });
          await symlink(outside, targetRoot, 'dir');
        }
        return [];
      });
      const scheduler = new ConnectedServiceMaterializedHomeCleanupScheduler({
        baseDir,
        nowMs: () => 10_000,
        orphanTtlMs: 1_000,
        attemptTtlMs: 1_000,
        removePath,
        getLiveMaterializationKeys: () => [],
        getRetainedMaterializationKeys: retainedReads,
      });

      await expect(scheduler.reconcile()).resolves.toEqual([
        expect.objectContaining({
          path: targetRoot,
          cleaned: false,
          retained: true,
          targetKind: 'identity_root',
        }),
      ]);

      expect(removePath).not.toHaveBeenCalled();
      await expectExists(outside);
    } finally {
      await removeTempDir(root);
      await removeTempDir(outside);
    }
  });
});
