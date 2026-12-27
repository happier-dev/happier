import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  openRepositoryFilesPullRequest,
  type RepositoryFilesPullRequestHost,
  type RepositoryFilesPullRequestReview,
} from './repositoryFilesPullRequest';

const BASE_COMMIT = 'a'.repeat(40);
const HEAD_COMMIT = 'b'.repeat(40);
const WORKTREE_PATH = '/repo/.worktrees/w23-pr';
const BRANCH_NAME = 'happier/w23-pr';

const PULL_REQUEST_FIXTURE = {
  provider: {
    id: 'happier.scm.forge.github/github',
    kind: 'github' as const,
    displayName: 'GitHub',
    baseUrl: 'https://github.com',
    nameWithOwner: 'owner/repo',
    urlSafety: { allowedSchemes: ['https:'] },
  },
  number: 99,
  title: 'Update repository files',
  url: 'https://github.com/owner/repo/pull/99',
  headBranch: BRANCH_NAME,
  baseBranch: 'main',
  state: 'open' as const,
};

function createBaseExecuteScm(onCommit?: () => void): RepositoryFilesPullRequestHost['executeScm'] {
  return async (actionId) => {
    if (actionId === 'scm.worktree.create') {
      return { success: true, reused: false, worktreePath: WORKTREE_PATH, branchName: BRANCH_NAME };
    }
    if (actionId === 'scm.commit.create') {
      onCommit?.();
      return {
        success: true,
        publication: {
          state: 'published',
          expectedHeadOid: BASE_COMMIT,
          expectedRef: `refs/heads/${BRANCH_NAME}`,
          candidateOid: HEAD_COMMIT,
          indexReconciliation: 'reconciled',
        },
      };
    }
    if (actionId === 'scm.pullRequest.openOrReuse') {
      return { success: true, pullRequest: PULL_REQUEST_FIXTURE, nextAction: { kind: 'none' } };
    }
    if (actionId === 'scm.worktree.remove') {
      return { success: true };
    }
    throw new Error(`Unexpected SCM action: ${actionId}`);
  };
}

function createReview(files: RepositoryFilesPullRequestReview['files']): RepositoryFilesPullRequestReview {
  return {
    cwd: '/repo',
    baseCommit: BASE_COMMIT,
    baseBranch: 'main',
    branchName: BRANCH_NAME,
    title: 'Update repository files',
    files,
  };
}

describe('openRepositoryFilesPullRequest W23-5 bounded parallel file writes cost contract', () => {
  it('writes 8 distinct files with bounded concurrency peakInFlight === 4', async () => {
    const files: RepositoryFilesPullRequestReview['files'] = [
      ...Array.from({ length: 7 }, (_, index) => ({
        path: `file-${index}.txt`,
        before: null,
        content: `content-${index}\n`,
        expectedHash: null,
      })),
      {
        path: 'file-7.txt',
        before: 'obsolete\n',
        content: null,
        expectedHash: createHash('sha256').update('obsolete\n', 'utf8').digest('hex'),
      },
    ];

    let inFlight = 0;
    let peakInFlight = 0;
    const completedPaths: string[] = [];
    let releaseFirstWave: (() => void) | undefined;
    const firstWaveGate = new Promise<void>((resolve) => {
      const fallback = setTimeout(resolve, 30);
      releaseFirstWave = () => {
        clearTimeout(fallback);
        resolve();
      };
    });

    const track = async <T>(path: string, run: () => T): Promise<T> => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      if (inFlight >= 4) {
        releaseFirstWave?.();
      }
      try {
        await firstWaveGate;
        completedPaths.push(path);
        return run();
      } finally {
        inFlight -= 1;
      }
    };

    const host: RepositoryFilesPullRequestHost = {
      executeScm: createBaseExecuteScm(),
      writeFile: async (input) =>
        await track(input.path, () => ({
          success: true,
          hash: createHash('sha256').update(Buffer.from(input.content, 'base64')).digest('hex'),
        })),
      deleteFile: async (input) => await track(input.path, () => ({ success: true })),
    };

    const result = await openRepositoryFilesPullRequest(createReview(files), host);

    expect(result).toEqual({
      kind: 'pullRequest',
      pullRequest: PULL_REQUEST_FIXTURE,
      headCommit: HEAD_COMMIT,
      branchName: BRANCH_NAME,
    });
    expect(peakInFlight).toBe(4);
    expect([...completedPaths].sort()).toEqual(files.map((file) => file.path).sort());
  });

  it('falls back to serial execution when review.files contains duplicate paths', async () => {
    const files: RepositoryFilesPullRequestReview['files'] = [
      { path: 'dup.txt', before: null, content: 'first-version\n', expectedHash: null },
      { path: 'other.txt', before: null, content: 'other\n', expectedHash: null },
      { path: 'dup.txt', before: null, content: 'second-version\n', expectedHash: null },
      { path: 'final.txt', before: null, content: 'final\n', expectedHash: null },
    ];

    let inFlight = 0;
    let peakInFlight = 0;
    const callOrder: Array<{ path: string; expectedHash?: string | null | undefined }> = [];

    const host: RepositoryFilesPullRequestHost = {
      executeScm: createBaseExecuteScm(),
      writeFile: async (input) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        callOrder.push({ path: input.path, expectedHash: input.expectedHash });
        try {
          await new Promise<void>((resolve) => setTimeout(resolve, 5));
          return {
            success: true,
            hash: createHash('sha256').update(Buffer.from(input.content, 'base64')).digest('hex'),
          };
        } finally {
          inFlight -= 1;
        }
      },
      deleteFile: async () => ({ success: true }),
    };

    const result = await openRepositoryFilesPullRequest(createReview(files), host);

    expect(result.kind).toBe('pullRequest');
    expect(peakInFlight).toBe(1);
    expect(callOrder.map((entry) => entry.path)).toEqual(['dup.txt', 'other.txt', 'dup.txt', 'final.txt']);
    expect(callOrder[0]?.expectedHash).toBeNull();
    expect(callOrder[2]?.expectedHash).toBe(createHash('sha256').update('second-version\n', 'utf8').digest('hex'));
  });

  it('returns deterministic errorCode from the lowest failing index and exact writtenPaths on partial failure', async () => {
    const files: RepositoryFilesPullRequestReview['files'] = Array.from({ length: 8 }, (_, index) => ({
      path: `file-${index}.txt`,
      before: null,
      content: `content-${index}\n`,
      expectedHash: null,
    }));

    let commitCalls = 0;
    const startedPaths: string[] = [];
    const deferred = new Map<string, { promise: Promise<void>; resolve: () => void }>();
    for (const file of files) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      deferred.set(file.path, { promise, resolve });
    }

    const host: RepositoryFilesPullRequestHost = {
      executeScm: createBaseExecuteScm(() => {
        commitCalls += 1;
      }),
      writeFile: async (input) => {
        startedPaths.push(input.path);
        if (startedPaths.length === 4) {
          // Index 3 fails before index 2; index 2 must still win errorCode precedence.
          queueMicrotask(() => {
            deferred.get('file-3.txt')!.resolve();
            setTimeout(() => deferred.get('file-2.txt')!.resolve(), 2);
            setTimeout(() => {
              deferred.get('file-0.txt')!.resolve();
              deferred.get('file-1.txt')!.resolve();
            }, 4);
          });
        }
        await Promise.race([
          deferred.get(input.path)!.promise,
          new Promise<void>((resolve) => setTimeout(resolve, 40)),
        ]);
        if (input.path === 'file-2.txt') {
          return { success: false, error: 'index 2 conflict', errorCode: 'INDEX_2_CONFLICT' };
        }
        if (input.path === 'file-3.txt') {
          return { success: false, error: 'index 3 conflict', errorCode: 'INDEX_3_CONFLICT' };
        }
        return {
          success: true,
          hash: createHash('sha256').update(Buffer.from(input.content, 'base64')).digest('hex'),
        };
      },
      deleteFile: async () => ({ success: true }),
    };

    const result = await openRepositoryFilesPullRequest(createReview(files), host);

    expect(commitCalls).toBe(0);
    expect(result).toMatchObject({
      kind: 'partial',
      stage: 'write',
      errorCode: 'INDEX_2_CONFLICT',
    });
    if (result.kind !== 'partial' || !result.writtenPaths) throw new Error('Expected partial result with written paths');
    expect([...result.writtenPaths].sort()).toEqual(['file-0.txt', 'file-1.txt']);
    expect(startedPaths).toEqual(['file-0.txt', 'file-1.txt', 'file-2.txt', 'file-3.txt']);
  });

  it('waits for already-launched sibling writes to settle and records their paths in writtenPaths', async () => {
    const files: RepositoryFilesPullRequestReview['files'] = Array.from({ length: 8 }, (_, index) => ({
      path: `file-${index}.txt`,
      before: null,
      content: `content-${index}\n`,
      expectedHash: null,
    }));

    const startedPaths: string[] = [];
    const deferred = new Map<string, { promise: Promise<void>; resolve: () => void }>();
    for (const file of files) {
      let resolve!: () => void;
      const promise = new Promise<void>((r) => {
        resolve = r;
      });
      deferred.set(file.path, { promise, resolve });
    }

    const host: RepositoryFilesPullRequestHost = {
      executeScm: createBaseExecuteScm(),
      writeFile: async (input) => {
        startedPaths.push(input.path);
        if (startedPaths.length === 4) {
          // Index 2 fails first while in-flight sibling index 3 completes afterwards.
          queueMicrotask(() => {
            deferred.get('file-2.txt')!.resolve();
            setTimeout(() => {
              deferred.get('file-0.txt')!.resolve();
              deferred.get('file-1.txt')!.resolve();
              deferred.get('file-3.txt')!.resolve();
            }, 4);
          });
        }
        await Promise.race([
          deferred.get(input.path)!.promise,
          new Promise<void>((resolve) => setTimeout(resolve, 40)),
        ]);
        if (input.path === 'file-2.txt') {
          return { success: false, error: 'index 2 failed', errorCode: 'INDEX_2_FAILED' };
        }
        return {
          success: true,
          hash: createHash('sha256').update(Buffer.from(input.content, 'base64')).digest('hex'),
        };
      },
      deleteFile: async () => ({ success: true }),
    };

    const result = await openRepositoryFilesPullRequest(createReview(files), host);

    expect(result).toMatchObject({
      kind: 'partial',
      stage: 'write',
      errorCode: 'INDEX_2_FAILED',
    });
    if (result.kind !== 'partial') throw new Error('Expected partial result');
    expect([...(result.writtenPaths ?? [])].sort()).toEqual(['file-0.txt', 'file-1.txt', 'file-3.txt']);
    expect(startedPaths).toEqual(['file-0.txt', 'file-1.txt', 'file-2.txt', 'file-3.txt']);
  });

  it('falls back to serial execution for ancestor/descendant file-directory replacements', async () => {
    const files: RepositoryFilesPullRequestReview['files'] = [
      {
        path: 'config',
        before: 'legacy-file\n',
        content: null,
        expectedHash: createHash('sha256').update('legacy-file\n', 'utf8').digest('hex'),
      },
      {
        path: 'config.json',
        before: null,
        content: '{}\n',
        expectedHash: null,
      },
      {
        path: 'config/app.conf',
        before: null,
        content: 'enabled=true\n',
        expectedHash: null,
      },
    ];

    let inFlight = 0;
    let peakInFlight = 0;
    const events: string[] = [];

    const host: RepositoryFilesPullRequestHost = {
      executeScm: createBaseExecuteScm(),
      writeFile: async (input) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        events.push(`start:write:${input.path}`);
        try {
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
          events.push(`end:write:${input.path}`);
          return {
            success: true,
            hash: createHash('sha256').update(Buffer.from(input.content, 'base64')).digest('hex'),
          };
        } finally {
          inFlight -= 1;
        }
      },
      deleteFile: async (input) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        events.push(`start:delete:${input.path}`);
        try {
          await new Promise<void>((resolve) => setTimeout(resolve, 10));
          events.push(`end:delete:${input.path}`);
          return { success: true };
        } finally {
          inFlight -= 1;
        }
      },
    };

    const result = await openRepositoryFilesPullRequest(createReview(files), host);

    expect(result.kind).toBe('pullRequest');
    expect(peakInFlight).toBe(1);
    expect(events.indexOf('end:delete:config')).toBeLessThan(events.indexOf('start:write:config/app.conf'));
    expect(events).toEqual([
      'start:delete:config',
      'end:delete:config',
      'start:write:config.json',
      'end:write:config.json',
      'start:write:config/app.conf',
      'end:write:config/app.conf',
    ]);
  });

  it('falls back to serial execution for non-normalized alias paths and parent traversal segments', async () => {
    const aliasCases: ReadonlyArray<readonly [string, string]> = [
      ['a.txt', './a.txt'],
      ['dir\\a.txt', 'dir//a.txt'],
      ['dir/sub/../a.txt', 'dir/b.txt'],
    ];

    for (const [firstPath, secondPath] of aliasCases) {
      const files: RepositoryFilesPullRequestReview['files'] = [
        { path: firstPath, before: null, content: 'first\n', expectedHash: null },
        { path: secondPath, before: null, content: 'second\n', expectedHash: null },
      ];

      let inFlight = 0;
      let peakInFlight = 0;
      const callOrder: string[] = [];

      const host: RepositoryFilesPullRequestHost = {
        executeScm: createBaseExecuteScm(),
        writeFile: async (input) => {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          callOrder.push(input.path);
          try {
            await new Promise<void>((resolve) => setTimeout(resolve, 5));
            return {
              success: true,
              hash: createHash('sha256').update(Buffer.from(input.content, 'base64')).digest('hex'),
            };
          } finally {
            inFlight -= 1;
          }
        },
        deleteFile: async () => ({ success: true }),
      };

      const result = await openRepositoryFilesPullRequest(createReview(files), host);

      expect(result.kind).toBe('pullRequest');
      expect(peakInFlight).toBe(1);
      expect(callOrder).toEqual([firstPath, secondPath]);
    }
  });
});
