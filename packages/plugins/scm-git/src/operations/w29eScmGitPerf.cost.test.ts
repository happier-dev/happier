import { join } from 'node:path';
import {
  runWithBackendRuntimeServices,
  type BackendCommandRunInput,
  type BackendCommandRunResult,
  type BackendRuntimeServices,
} from '@happier-dev/plugin-sdk/scm/backend';
import { describe, expect, it, vi } from 'vitest';
import { resolveGitWorkspaceTransferSelection } from './resolveGitWorkspaceTransferEntries.js';
import { readGitRetentionFacts } from './worktreeRetentionFacts.js';

function ok(stdout = ''): BackendCommandRunResult {
  return { success: true, stdout, stderr: '', exitCode: 0 };
}

describe('w29e scm-git concurrency & spawn budget cost contracts', () => {
  it('eliminates redundant rev-parse spawns and parallelizes branch rev-list and worktree status in readGitRetentionFacts', async () => {
    const repoRoot = '/repo/main';
    const commonDir = '/repo/main/.git';
    const branchCount = 12;
    const worktreeCount = 8;

    const headsOutput = Array.from({ length: branchCount }, (_, i) =>
      `refs/heads/feat-${i}\0${String(i).padStart(40, 'a')}\0refs/remotes/origin/feat-${i}`,
    ).join('\n') + '\n';

    const allRefsOutput = [
      ...Array.from({ length: branchCount }, (_, i) => `refs/heads/feat-${i}\0${String(i).padStart(40, 'a')}`),
      ...Array.from({ length: branchCount }, (_, i) => `refs/remotes/origin/feat-${i}\0${String(i).padStart(40, 'b')}`),
    ].join('\n') + '\n';

    const worktreePaths = [repoRoot, ...Array.from({ length: worktreeCount - 1 }, (_, i) => `/repo/wt-${i}`)];
    const worktreeListOutput = worktreePaths.map((wt) =>
      `worktree ${wt}\0HEAD ${'a'.repeat(40)}\0branch refs/heads/feat-0\0\0`,
    ).join('');

    let revParseVerifyCalls = 0;
    let revListInFlight = 0;
    let maxRevListInFlight = 0;
    let statusInFlight = 0;
    let maxStatusInFlight = 0;

    const runCommand = vi.fn(async (input: BackendCommandRunInput): Promise<BackendCommandRunResult> => {
      const args = input.args;
      if (args[0] === 'rev-parse' && args.includes('--git-dir')) {
        return ok(`${commonDir}\n`);
      }
      if (args[0] === 'rev-parse' && args.includes('--git-common-dir')) {
        return ok(`${commonDir}\n`);
      }
      if (args[0] === 'rev-parse' && args.includes('--show-toplevel')) {
        return ok(`${repoRoot}\n`);
      }
      if (args[0] === 'symbolic-ref') {
        return ok('feat-0\n');
      }
      if (args[0] === 'rev-parse' && args[1] === '--verify') {
        if (args[2] !== 'HEAD') {
          revParseVerifyCalls += 1;
        }
        return ok('b'.repeat(40) + '\n');
      }
      if (args[0] === 'for-each-ref' && args.includes('refs/heads')) {
        return ok(headsOutput);
      }
      if (args[0] === 'for-each-ref') {
        return ok(allRefsOutput);
      }
      if (args[0] === 'stash') {
        return ok('');
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return ok(worktreeListOutput);
      }
      if (args[0] === 'rev-list' && args[1] === '--count') {
        revListInFlight += 1;
        maxRevListInFlight = Math.max(maxRevListInFlight, revListInFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        revListInFlight -= 1;
        return ok('2\n');
      }
      if (args.includes('status') && args.includes('--porcelain=v2')) {
        statusInFlight += 1;
        maxStatusInFlight = Math.max(maxStatusInFlight, statusInFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        statusInFlight -= 1;
        return ok(`1 .M N... 100644 100644 100644 ${'b'.repeat(40)} ${'b'.repeat(40)} modified-${input.cwd.split('/').pop()}.txt\0`);
      }
      return ok('');
    });

    const fakeFs = {
      lstat: vi.fn(async (target: string) => {
        if (target === join(repoRoot, '.git')) {
          return { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
        }
        return { isFile: () => false, isDirectory: () => true, isSymbolicLink: () => false };
      }),
      realpath: vi.fn(async (target: string) => target),
      readFile: vi.fn(async () => { throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' }); }),
    } as unknown as NonNullable<BackendRuntimeServices['repositoryFileSystem']>;

    const result = await runWithBackendRuntimeServices({
      readEnvironment: () => ({}),
      repositoryFileSystem: fakeFs,
      runCommand,
      runCommandStreaming: runCommand,
    }, () => readGitRetentionFacts(repoRoot, repoRoot));

    expect(result).toBeDefined();
    expect(result?.kind).toBe('main');
    if (!result || result.kind !== 'main') throw new Error('expected main retention');
    expect(result.losses?.unpushedBranches).toHaveLength(branchCount);
    expect(result.losses?.changes).toHaveLength(worktreeCount);
    // Exact deterministic order of changes matching sorted worktree paths.
    expect(result.losses?.changes.map((c) => c.worktreePath)).toEqual([...worktreePaths].sort());

    // Zero redundant rev-parse --verify calls (upstreams already exist in refs.stdout).
    expect(revParseVerifyCalls).toBe(0);
    // Bounded concurrency (4..6) for branch rev-list and worktree status.
    expect(maxRevListInFlight).toBeGreaterThanOrEqual(4);
    expect(maxRevListInFlight).toBeLessThanOrEqual(6);
    expect(maxStatusInFlight).toBeGreaterThanOrEqual(4);
    expect(maxStatusInFlight).toBeLessThanOrEqual(6);
  });

  it('parallelizes read-only git ls-files spawns and excluded-path lstat calls in resolveGitWorkspaceTransferSelection', async () => {
    const cwd = '/repo/workspace';
    const ignoredFiles = Array.from({ length: 48 }, (_, i) => `node_modules/pkg-${i}/index.js`);

    let gitInFlight = 0;
    let maxGitInFlight = 0;
    let lstatInFlight = 0;
    let maxLstatInFlight = 0;

    const runCommand = vi.fn(async (input: BackendCommandRunInput): Promise<BackendCommandRunResult> => {
      gitInFlight += 1;
      maxGitInFlight = Math.max(maxGitInFlight, gitInFlight);
      await new Promise((resolve) => setTimeout(resolve, 12));
      gitInFlight -= 1;
      if (input.args.includes('check-ignore')) {
        return ok('missing.env\0');
      }
      if (input.args.includes('-i')) {
        return ok(`${ignoredFiles.join('\0')}\0`);
      }
      return ok('? src/app.ts\0? README.md\0');
    });

    const fakeFs = {
      lstat: vi.fn(async (target: string) => {
        lstatInFlight += 1;
        maxLstatInFlight = Math.max(maxLstatInFlight, lstatInFlight);
        await new Promise((resolve) => setTimeout(resolve, 8));
        lstatInFlight -= 1;
        if (target.endsWith('missing.env')) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }
        return { isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false };
      }),
    } as unknown as NonNullable<BackendRuntimeServices['repositoryFileSystem']>;

    const result = await runWithBackendRuntimeServices({
      readEnvironment: () => ({}),
      repositoryFileSystem: fakeFs,
      runCommand,
      runCommandStreaming: runCommand,
    }, () => resolveGitWorkspaceTransferSelection({
      context: { cwd, projectKey: `test:${cwd}`, detection: { isRepo: true, rootPath: cwd, mode: '.git' } },
      workspaceTransfer: {
        strategy: 'transfer_snapshot',
        includeIgnoredMode: 'exclude',
        ignoredIncludeGlobs: [],
        exclusionCandidates: ['missing.env'],
      },
    }));

    expect(result.entries.map((e) => e.relativePath)).toEqual(['README.md', 'src/app.ts']);
    expect(result.excludedPaths).toHaveLength(49);
    expect(maxGitInFlight).toBeGreaterThanOrEqual(2);
    expect(maxLstatInFlight).toBeGreaterThanOrEqual(8);
  });
});
