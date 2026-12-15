import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { getGitWorktreesEnrichment } from './repository.js';
import { runWithRealGitScmRuntime } from './testkit/scmRuntime.test-support.js';

const roots: string[] = [];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe('worktree branch facts', { timeout: 60_000 }, () => {
    it("reads a linked checkout's upstream from its own worktree config", async () => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-branch-config-')));
        roots.push(root);
        const repo = join(root, 'repo');
        const linked = join(root, 'linked');
        git(root, 'init', '--bare', '-b', 'main', 'origin.git');
        git(root, 'init', '--bare', '-b', 'main', 'backup.git');
        git(root, 'init', '-b', 'main', 'repo');
        git(repo, 'config', 'user.name', 'Branch config fixture');
        git(repo, 'config', 'user.email', 'branch@example.invalid');
        await writeFile(join(repo, 'file'), 'base\n');
        git(repo, 'add', '.');
        git(repo, 'commit', '-m', 'base');
        git(repo, 'remote', 'add', 'origin', join(root, 'origin.git'));
        git(repo, 'remote', 'add', 'backup', join(root, 'backup.git'));
        git(repo, 'push', '-q', 'origin', 'main');
        git(repo, 'remote', 'set-head', 'origin', 'main');
        git(repo, 'worktree', 'add', '-q', '-b', 'feature', linked);
        await writeFile(join(linked, 'file'), 'one\n');
        git(linked, 'commit', '-qam', 'one');
        git(linked, 'push', '-q', 'origin', 'feature');
        await writeFile(join(linked, 'file'), 'two\n');
        git(linked, 'commit', '-qam', 'two');
        git(linked, 'push', '-q', 'backup', 'feature');
        // Only the linked checkout tracks origin/feature; the shared config names no upstream for it.
        git(repo, 'config', 'extensions.worktreeConfig', 'true');
        git(linked, 'config', '--worktree', 'branch.feature.remote', 'origin');
        git(linked, 'config', '--worktree', 'branch.feature.merge', 'refs/heads/feature');

        const response = await runWithRealGitScmRuntime(() => getGitWorktreesEnrichment({
            context: { cwd: repo, projectKey: repo, detection: { isRepo: true, rootPath: repo, mode: '.git' } },
            request: { worktreePaths: [repo, linked] },
        }));
        const entry = response.worktrees?.find(worktree => worktree.path === linked);

        expect(entry?.upstream).toBe('origin/feature');
        expect(entry?.ahead).toBe(1);
    });
});
