import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import type { ScmBackendRegistry } from '@/scm/registry';

const tracker = vi.hoisted(() => ({
  canonicalEqualsCalls: 0,
  insideRootCalls: 0,
}));

vi.mock('@/utils/path/expandHomeDirPath', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/utils/path/expandHomeDirPath')>();
  return {
    ...actual,
    canonicalAbsolutePathsEqual: (left: string, right: string) => {
      tracker.canonicalEqualsCalls += 1;
      return actual.canonicalAbsolutePathsEqual(left, right);
    },
    isCanonicalAbsolutePathInsideRoot: (root: string, target: string) => {
      tracker.insideRootCalls += 1;
      return actual.isCanonicalAbsolutePathInsideRoot(root, target);
    },
  };
});

vi.mock('@/scm/readWorktreeChangeFingerprint', () => ({
  readWorktreeChangeStatus: vi.fn(async () => ''),
  readWorktreeChangeFingerprint: vi.fn(async (path: string) => ({
    kind: 'available' as const,
    fingerprint: `fp:${path}`,
  })),
}));

import { readStorageWorktrees } from './readStorageWorktrees';

describe('W69 readStorageWorktrees O(W+C) canonical candidate index cost contract', () => {
  it('avoids O(W * C) canonicalAbsolutePathsEqual scans when matching worktrees against candidates', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'w69-worktrees-idx-')));
    const count = 25;
    const repoDir = join(root, 'main-repo');
    const candidateDirs = Array.from({ length: count }, (_, i) => join(root, `extra-wt-${i}`));
    try {
      await mkdir(join(repoDir, '.git'), { recursive: true });
      await Promise.all(candidateDirs.map((dir) => mkdir(join(dir, '.git'), { recursive: true })));

      const fakeBackend = {
        id: 'git',
        statusSnapshot: async () => ({
          success: true,
          snapshot: {
            repo: {
              isRepo: true,
              rootPath: repoDir,
              worktrees: [
                { path: repoDir, isMain: true },
                ...candidateDirs.map((path) => ({ path, isMain: false })),
              ],
            },
            capabilities: { worktreeRetention: true },
            pullRequestStatus: undefined,
          },
        }),
        worktreesEnrichment: async ({ request }: { request: { worktreePaths: string[] } }) => ({
          success: true,
          worktrees: request.worktreePaths.map((path) => ({ path })),
        }),
      };

      const fakeRegistry = {
        selectBackend: async () => ({
          backend: fakeBackend,
          detection: { isRepo: true, rootPath: repoDir, mode: '.git' },
        }),
      } as unknown as ScmBackendRegistry;

      tracker.canonicalEqualsCalls = 0;
      const result = await readStorageWorktrees({
        cwds: [repoDir],
        candidatePaths: candidateDirs,
        registry: fakeRegistry,
      });

      expect(result.length).toBe(count + 1);
      // Before fix: [...candidates].some(path => canonicalAbsolutePathsEqual(path, worktree.path))
      // ran O(W * C) = 25 * 13 = ~325+ canonicalAbsolutePathsEqual calls!
      // After fix: precomputed Set<string> lookup performs 0 quadratic canonicalAbsolutePathsEqual calls.
      expect(tracker.canonicalEqualsCalls).toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
