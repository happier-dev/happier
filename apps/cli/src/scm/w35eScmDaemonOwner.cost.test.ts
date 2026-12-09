import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { registerScmHandlers } from '@/rpc/handlers/scm';
import type { RpcHandler } from '@/api/rpc/types';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { createScmHostingProviderRegistry } from '@/scm/hostingProviders/registry';
import { readGitComparisonFiles } from '@/scm/comparisons/readGitComparisonFiles';
import { runWithScmCommandRunner } from '@/scm/runtime';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource, type WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { createGitScmBackendRuntimeRegistration } from '../../../../packages/plugins/scm-git/src/backend';

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createRealGitRegistry() {
  const registration = createGitScmBackendRuntimeRegistration();
  const runtime = registration.runtime!;
  const backend = createRegisteredScmBackendAdapter({
    definition: { id: registration.id, kind: 'git' },
    qualifiedId: `happier.scm.backend.git:${registration.id}`,
    executableDefinition: {
      repoModes: runtime.repoModes,
      capabilities: runtime.capabilities,
      commands: runtime.commands,
    },
    registration,
    hostingProviderRuntimeServices: {
      resolveScmHostingProviderRegistry: async () => createScmHostingProviderRegistry({ providers: [] }),
    },
  });
  return createScmBackendRegistry([backend]);
}

function createSpawnObserver(): {
  source: WorkspaceSource;
  spawns: Array<{ command: string; args: string[]; cwd?: string }>;
  reset: () => void;
} {
  const spawns: Array<{ command: string; args: string[]; cwd?: string }> = [];
  const source: WorkspaceSource = {
    ...localWorkspaceSource,
    spawn(input) {
      spawns.push({ command: input.command, args: [...input.args], cwd: input.cwd });
      return localWorkspaceSource.spawn(input);
    },
  };
  return {
    source,
    spawns,
    reset: () => {
      spawns.length = 0;
    },
  };
}

function isDetectRepoSpawn(spawn: Readonly<{ args: readonly string[] }>): boolean {
  return spawn.args.includes('rev-parse')
    && spawn.args.includes('--is-inside-work-tree')
    && spawn.args.includes('--show-toplevel');
}

describe('W35-E Daemon SCM owner spawn cost contracts', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function createRepoFixture(): { root: string; trackedFile: string; treeOid: string } {
    const root = mkdtempSync(join(tmpdir(), 'happier-w35e-scm-'));
    tempDirs.push(root);
    runGit(root, ['init', '--initial-branch=main']);
    runGit(root, ['config', 'user.name', 'W35E Author']);
    runGit(root, ['config', 'user.email', 'w35e@example.test']);
    const trackedFile = 'src/app.ts';
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, trackedFile), 'export const value = 1;\n');
    runGit(root, ['add', '.']);
    runGit(root, ['commit', '-m', 'initial commit']);
    const treeOid = runGit(root, ['rev-parse', 'HEAD^{tree}']);
    writeFileSync(join(root, trackedFile), 'export const value = 2;\n');
    return { root, trackedFile, treeOid };
  }

  it('reuses stat-validated local repository detection across sequential review RPCs and fresh daemon registries (1 detect spawn instead of N)', async () => {
    const { root, trackedFile } = createRepoFixture();
    const observer = createSpawnObserver();

    const makeRpc = () => {
      const handlers = new Map<string, RpcHandler>();
      registerScmHandlers(
        { registerHandler: (method, handler) => { handlers.set(method, handler); } },
        root,
        { registry: createRealGitRegistry(), selectWorkspaceSource: () => observer.source },
      );
      return async <T>(method: string, req: unknown): Promise<T> => {
        const handler = handlers.get(method);
        if (!handler) throw new Error(`Missing handler ${method}`);
        return (await handler(req, { signal: new AbortController().signal })) as T;
      };
    };

    // Simulate production daemon behavior where each RPC acquires a fresh registry instance
    const status = await makeRpc()<any>(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: root });
    const branches = await makeRpc()<any>(RPC_METHODS.SCM_BRANCH_LIST, { cwd: root, includeRemotes: false });
    const log = await makeRpc()<any>(RPC_METHODS.SCM_LOG_LIST, { cwd: root, limit: 10, skip: 0 });
    const diff1 = await makeRpc()<any>(RPC_METHODS.SCM_DIFF_FILE, { cwd: root, path: trackedFile, area: 'pending' });
    const diff2 = await makeRpc()<any>(RPC_METHODS.SCM_DIFF_FILE, { cwd: root, path: trackedFile, area: 'both' });

    expect(status.success).toBe(true);
    expect(branches.success).toBe(true);
    expect(branches.branches).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'main', isCurrent: true })]));
    expect(log.success).toBe(true);
    expect(log.entries).toHaveLength(1);
    expect(diff1.success).toBe(true);
    expect(diff1.diff).toContain('+export const value = 2;');
    expect(diff2.success).toBe(true);
    expect(diff2.diff).toContain('+export const value = 2;');

    const detectSpawns = observer.spawns.filter(isDetectRepoSpawn);
    // Cost contract: 5 sequential RPCs over fresh registries spawn git rev-parse detectRepo once, not 5x.
    expect(detectSpawns).toHaveLength(1);

    // Routine Git metadata writes inside `.git/` (e.g. staging/committing) must not spuriously
    // bust cached local repo detection when `.git` inode/owner and `.git/config` are unchanged.
    runGit(root, ['add', trackedFile]);
    runGit(root, ['commit', '-m', 'second commit']);
    observer.reset();
    const afterCommit = await makeRpc()<any>(RPC_METHODS.SCM_LOG_LIST, { cwd: root, limit: 10, skip: 0 });
    expect(afterCommit.success).toBe(true);
    expect(afterCommit.entries).toHaveLength(2);
    expect(observer.spawns.filter(isDetectRepoSpawn)).toHaveLength(0);
  });

  it('coalesces concurrent cold detectRepo calls for the same local repository into a single git probe', async () => {
    const { root } = createRepoFixture();
    const observer = createSpawnObserver();

    await runWithWorkspaceSource(observer.source, async () => {
      const results = await Promise.all([
        createRealGitRegistry().selectBackend({ cwd: root, workingDirectory: root }),
        createRealGitRegistry().selectBackend({ cwd: root, workingDirectory: root }),
        createRealGitRegistry().selectBackend({ cwd: root, workingDirectory: root }),
        createRealGitRegistry().selectBackend({ cwd: root, workingDirectory: root }),
      ]);

      for (const selected of results) {
        expect(selected?.detection).toEqual({ isRepo: true, rootPath: root, mode: '.git' });
      }
    });

    const detectSpawns = observer.spawns.filter(isDetectRepoSpawn);
    expect(detectSpawns).toHaveLength(1);
  });

  it('invalidates immediately without TTL wait on .git removal, git init, nested git init, .git/config edit, and custom runners', async () => {
    const { root } = createRepoFixture();
    const subDir = join(root, 'nested-pkg');
    mkdirSync(subDir, { recursive: true });
    const observer = createSpawnObserver();

    await runWithWorkspaceSource(observer.source, async () => {
      // 1. Subdir initially resolves to parent root
      const firstSub = await createRealGitRegistry().selectBackend({ cwd: subDir, workingDirectory: root });
      expect(firstSub?.detection).toEqual({ isRepo: true, rootPath: root, mode: '.git' });

      // 2. Nested git init inside subDir immediately invalidates cached parent root
      runGit(subDir, ['init', '--initial-branch=main']);
      const secondSub = await createRealGitRegistry().selectBackend({ cwd: subDir, workingDirectory: root });
      expect(secondSub?.detection).toEqual({ isRepo: true, rootPath: subDir, mode: '.git' });

      // 3. Removing .git from subDir immediately re-detects parent root
      rmSync(join(subDir, '.git'), { recursive: true, force: true });
      const thirdSub = await createRealGitRegistry().selectBackend({ cwd: subDir, workingDirectory: root });
      expect(thirdSub?.detection).toEqual({ isRepo: true, rootPath: root, mode: '.git' });

      // 4. Removing .git from root immediately reports non-repository (never stale positive)
      rmSync(join(root, '.git'), { recursive: true, force: true });
      const afterRemove = await createRealGitRegistry().selectBackend({ cwd: root, workingDirectory: root });
      expect(afterRemove).toBeNull();

      // 5. Re-initializing .git immediately reports repository (negatives are never cached)
      runGit(root, ['init', '--initial-branch=main']);
      const afterReinit = await createRealGitRegistry().selectBackend({ cwd: root, workingDirectory: root });
      expect(afterReinit?.detection).toEqual({ isRepo: true, rootPath: root, mode: '.git' });

      // 6. Modifying .git/config (e.g. core.bare=true) immediately invalidates cached detection
      observer.reset();
      runGit(root, ['config', 'core.bare', 'true']);
      const afterBare = await createRealGitRegistry().selectBackend({ cwd: root, workingDirectory: root });
      expect(afterBare?.detection).toEqual({ isRepo: true, rootPath: null, mode: '.git' });
      expect(observer.spawns.filter(isDetectRepoSpawn)).toHaveLength(1);
      runGit(root, ['config', 'core.bare', 'false']);
      const afterUnbare = await createRealGitRegistry().selectBackend({ cwd: root, workingDirectory: root });
      expect(afterUnbare?.detection).toEqual({ isRepo: true, rootPath: root, mode: '.git' });

      // 7. Custom command runner never reads local host detection cache
      const customRunnerCalls: string[][] = [];
      const customSelected = await runWithScmCommandRunner(async (cmd) => {
        customRunnerCalls.push([...cmd.args]);
        return { success: false, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git', exitCode: 128 };
      }, () => createRealGitRegistry().selectBackend({ cwd: root, workingDirectory: root }));
      expect(customSelected).toBeNull();
      expect(customRunnerCalls).toHaveLength(1);
    });
  });

  it('skips git diff spawn and temp-dir allocation in readGitComparisonFiles when before and after are identical verified OIDs', async () => {
    const { root, trackedFile, treeOid } = createRepoFixture();
    const observer = createSpawnObserver();

    await runWithWorkspaceSource(observer.source, async () => {
      const same = await readGitComparisonFiles({ cwd: root, before: treeOid, after: treeOid });
      expect(same).toEqual({ files: [], reasons: [], enumerationComplete: true });
      expect(observer.spawns).toHaveLength(0);

      // Control: distinct tree OIDs still run git diff and return exact patch evidence
      runGit(root, ['add', trackedFile]);
      const nextTreeOid = runGit(root, ['write-tree']);
      observer.reset();

      const changed = await readGitComparisonFiles({ cwd: root, before: treeOid, after: nextTreeOid });
      expect(changed.enumerationComplete).toBe(true);
      expect(changed.files).toHaveLength(1);
      expect(changed.files[0]?.path).toBe(trackedFile);
      expect(changed.files[0]?.unifiedDiff).toContain('+export const value = 2;');
      expect(observer.spawns).toHaveLength(1);
    });
  });
});
