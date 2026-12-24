import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runWithBackendRuntimeServices } from '@happier-dev/plugin-sdk/scm/backend';
import { readRepositoryFileSystem } from '../repositoryFileSystem.js';
import { materializeGitWorkspaceCheckoutAtPath } from './materializeGitWorkspaceCheckout.js';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const roots: string[] = [];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

afterEach(async () => {
  await Promise.all(roots.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});

describe('SCM-Git worktree probe concurrency cost contract (W88-P6 W8)', () => {
  it('probes registered worktree paths concurrently in materializeGitWorkspaceCheckoutAtPath', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-scm-git-mat-'));
    roots.push(root);
    const repo = join(root, 'repo');
    await mkdir(repo);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 'Fixture');
    git(repo, 'config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(repo, 'a.txt'), 'hello');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'init');
    for (let i = 0; i < 6; i += 1) {
      git(repo, 'worktree', 'add', '-b', `wt-${i}`, join(root, `wt-${i}`), 'main');
    }
    const targetPath = join(root, 'new-target-wt');

    const baseFs = readRepositoryFileSystem();
    let inFlightLstat = 0;
    let maxInFlightLstat = 0;
    const wrappedFs = {
      ...baseFs,
      lstat: async (p: string) => {
        const tracked = p.includes('/wt-');
        if (tracked) {
          inFlightLstat += 1;
          maxInFlightLstat = Math.max(maxInFlightLstat, inFlightLstat);
          await delay(20);
          inFlightLstat -= 1;
        }
        return await baseFs.lstat(p);
      },
    };

    const res = await runWithBackendRuntimeServices({
      repositoryFileSystem: wrappedFs,
      runCommand: async (input) => {
        try {
          const stdout = execFileSync(input.command, input.args, {
            cwd: input.cwd,
            input: input.stdin,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          return { success: true, stdout, stderr: '', exitCode: 0 };
        } catch (error) {
          const e = error as { status?: number; stdout?: string; stderr?: string };
          return { success: false, stdout: e.stdout ?? '', stderr: e.stderr ?? '', exitCode: e.status ?? 1 };
        }
      },
    }, () => materializeGitWorkspaceCheckoutAtPath({
      repoRoot: repo,
      targetPath,
      displayName: 'fresh-branch',
      baseRef: 'main',
      branchMode: 'new',
    }));

    expect(res.reused).toBe(false);
    expect(maxInFlightLstat).toBeGreaterThanOrEqual(4);
  });
});
