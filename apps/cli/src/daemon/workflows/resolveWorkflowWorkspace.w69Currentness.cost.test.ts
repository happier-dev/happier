import { describe, expect, it } from 'vitest';
import { runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import {
  verifyWorkflowWorkspaceCurrentness,
  type WorkflowWorkspaceCreationIntent,
  type WorkflowWorkspaceDescriptor,
} from './resolveWorkflowWorkspace';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function createFakeWorkspaceSource(realpathImpl: (path: string) => Promise<string>): WorkspaceSource {
  return {
    realpath: realpathImpl,
    stat: async () => ({ isDirectory: () => true } as Awaited<ReturnType<WorkspaceSource['stat']>>),
  } as unknown as WorkspaceSource;
}

describe('W69 verifyWorkflowWorkspaceCurrentness realpath cost contract', () => {
  const workspace: WorkflowWorkspaceDescriptor = {
    machineId: 'm1',
    directory: '/wt/repo/sub',
    checkoutRootPath: '/wt/repo',
    checkout: { kind: 'git_worktree', branchName: 'main' },
  };
  const creationIntent: WorkflowWorkspaceCreationIntent = {
    kind: 'git_worktree',
    sourceDirectory: '/src/repo',
    baseRef: 'main',
    displayName: 'wt',
    branchMode: 'new',
  };

  it('skips realpath when identical strings match and fails fast without creationIntent', async () => {
    let realpathCalls = 0;
    const source = createFakeWorkspaceSource(async (path) => {
      realpathCalls += 1;
      return path;
    });

    const result = await runWithWorkspaceSource(source, () => verifyWorkflowWorkspaceCurrentness(workspace, {
      creationIntent,
      pathIsDirectory: async () => true,
      inspectLocation: async ({ candidatePath }) => ({
        backendId: 'git',
        inspection: { rootPath: candidatePath === '/wt/repo/sub' ? '/wt/repo' : '/src/repo' },
        checkoutDiscovery: [
          { kind: 'git_worktree', path: '/wt/other-1', repositoryIdentityPath: '/git/common' },
          { kind: 'git_worktree', path: '/wt/repo', repositoryIdentityPath: '/git/common' },
        ],
      }),
    }));
    expect(result).toBe('available');
    // Exact string matches for rootPath, matching checkout path, and repositoryIdentityPath need 0 realpath calls
    // (only /wt/other-1 vs /wt/repo differs -> at most 2 realpath calls, down from 8 serial calls).
    expect(realpathCalls).toBeLessThanOrEqual(2);

    realpathCalls = 0;
    const noIntentResult = await runWithWorkspaceSource(source, () => verifyWorkflowWorkspaceCurrentness(workspace, {
      pathIsDirectory: async () => true,
      inspectLocation: async () => ({
        backendId: 'git',
        inspection: { rootPath: '/wt/repo' },
        checkoutDiscovery: [
          { kind: 'git_worktree', path: '/wt/other-1', repositoryIdentityPath: '/git/common' },
          { kind: 'git_worktree', path: '/wt/other-2', repositoryIdentityPath: '/git/common' },
        ],
      }),
    }));
    expect(noIntentResult).toBe('conflict');
    expect(realpathCalls).toBe(0);
  });

  it('canonicalizes workspace.checkoutRootPath once and overlaps realpath across symlinked candidates', async () => {
    let active = 0;
    let peak = 0;
    let rootRealpathCalls = 0;
    const source = createFakeWorkspaceSource(async (path) => {
      active += 1;
      peak = Math.max(peak, active);
      if (path === '/link/wt/repo') rootRealpathCalls += 1;
      await delay(15);
      active -= 1;
      return path.replace(/^\/link/, '/real');
    });

    const symlinkWorkspace: WorkflowWorkspaceDescriptor = {
      ...workspace,
      directory: '/link/wt/repo/sub',
      checkoutRootPath: '/link/wt/repo',
    };

    const result = await runWithWorkspaceSource(source, () => verifyWorkflowWorkspaceCurrentness(symlinkWorkspace, {
      creationIntent,
      pathIsDirectory: async () => true,
      inspectLocation: async ({ candidatePath }) => ({
        backendId: 'git',
        inspection: { rootPath: candidatePath === '/link/wt/repo/sub' ? '/real/wt/repo' : '/real/src/repo' },
        checkoutDiscovery: [
          { kind: 'git_worktree', path: '/real/wt/other-1', repositoryIdentityPath: '/real/git/common' },
          { kind: 'git_worktree', path: '/real/wt/other-2', repositoryIdentityPath: '/real/git/common' },
          { kind: 'git_worktree', path: '/real/wt/other-3', repositoryIdentityPath: '/real/git/common' },
          { kind: 'git_worktree', path: '/real/wt/repo', repositoryIdentityPath: '/real/git/common' },
        ],
      }),
    }));

    expect(result).toBe('available');
    // Before fix: /link/wt/repo was realpath-ed 1 + 4 = 5 times, and all realpaths ran serially (peak === 1).
    // After fix: /link/wt/repo is realpath-ed once, and candidate realpaths overlap (peak >= 2).
    expect(rootRealpathCalls).toBe(1);
    expect(peak).toBeGreaterThanOrEqual(2);
  });
});
