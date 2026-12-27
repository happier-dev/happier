import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readWorktreeStatusEnrichmentForPaths } from './worktreeStatusEnricher.js';
import { readGitRetentionFacts } from './operations/worktreeRetentionFacts.js';
import { gitWorktreeRemoveArchivedClean } from './operations/archivedCleanWorktree.js';
import { runWithRealGitScmRuntime } from './testkit/scmRuntime.test-support.js';
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
it('reports no-upstream unpushed commits, lock identity and only user-action last use', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-worktree-facts-')); roots.push(root);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    git('init', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(root, 'file'), 'original'); git('add', '.'); git('commit', '-m', 'initial');
    const path = join(root, '.dev', 'worktree', 'feature'); git('worktree', 'add', '-b', 'feature', path);
    git('worktree', 'lock', '--reason', 'kept-by-user', path);
    const maintenance = new Date(Date.now() + 86_400_000);
    await utimes(join(root, '.git', 'worktrees', 'feature', 'index'), maintenance, maintenance);
    const [facts] = await runWithRealGitScmRuntime(() => readWorktreeStatusEnrichmentForPaths({ worktreePaths: [path] }));
    expect(facts).toMatchObject({ path, changeCount: 0, ahead: 1, upstream: null, upstreamGone: false,
        isLocked: true, lockReason: 'kept-by-user', headOid: git('rev-parse', 'HEAD') });
    expect(facts).not.toHaveProperty('mergedIntoDefault');
    expect(facts!.lastActivityAt).toBeLessThan(maintenance.getTime());
});
it('uses the upstream remote default when different remotes share the same default branch name', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-worktree-default-')); roots.push(root);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    git('init', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(root, 'file'), 'original'); git('add', '.'); git('commit', '-m', 'initial');
    const initial = git('rev-parse', 'HEAD');
    const path = join(root, '.dev', 'worktree', 'feature'); git('worktree', 'add', '-b', 'feature', path);
    git('-C', path, 'commit', '--allow-empty', '-m', 'feature');
    const head = git('-C', path, 'rev-parse', 'HEAD');
    git('remote', 'add', 'origin', root); git('remote', 'add', 'team', root);
    git('update-ref', 'refs/remotes/origin/main', initial); git('update-ref', 'refs/remotes/team/main', head);
    git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    git('symbolic-ref', 'refs/remotes/team/HEAD', 'refs/remotes/team/main');
    git('-C', path, 'branch', '--set-upstream-to=team/main');
    const [facts] = await runWithRealGitScmRuntime(() => readWorktreeStatusEnrichmentForPaths({ worktreePaths: [path] }));
    expect(facts).toMatchObject({ ahead: 0, upstream: 'team/main', mergedIntoDefault: true });
});
it('SCM-01: keeps patch-ID-matched unpushed branches visible in retention losses with advisory mergedByPatchId: true', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-worktree-retention-patchid-'))); roots.push(root);
    const bare = join(root, 'origin.git');
    const repo = join(root, 'repo');
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    execFileSync('git', ['init', '--bare', bare], { encoding: 'utf8' });
    execFileSync('git', ['init', '-b', 'main', repo], { encoding: 'utf8' });
    git(repo, 'config', 'user.name', 'Fixture'); git(repo, 'config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(repo, 'base.txt'), 'base\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-m', 'initial');
    git(repo, 'remote', 'add', 'origin', bare);
    git(repo, 'push', '-u', 'origin', 'main');
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

    git(repo, 'checkout', '-b', 'branch-squashed', 'main');
    await writeFile(join(repo, 'squashed.txt'), 'squashed-content\n');
    git(repo, 'add', 'squashed.txt'); git(repo, 'commit', '-m', 'squashed commit');

    git(repo, 'checkout', '-b', 'branch-unmerged', 'main');
    await writeFile(join(repo, 'unmerged.txt'), 'unmerged-content\n');
    git(repo, 'add', 'unmerged.txt'); git(repo, 'commit', '-m', 'unmerged commit');

    git(repo, 'checkout', 'main');
    git(repo, 'merge', '--squash', 'branch-squashed');
    git(repo, 'commit', '-m', 'squash branch-squashed');
    git(repo, 'push', 'origin', 'main');

    const retention = await runWithRealGitScmRuntime(() => readGitRetentionFacts(repo, repo));
    expect(retention?.kind).toBe('main');
    expect(retention?.losses?.unpushedBranches).toEqual(expect.arrayContaining([
        { name: 'branch-squashed', ahead: 1, mergedByPatchId: true },
        { name: 'branch-unmerged', ahead: 1 },
    ]));
    expect(retention?.losses?.unpushedBranches).toHaveLength(2);
});

it('agrees on squash merges with a local default and no remote HEAD, and retains unsafe worktrees', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-worktree-local-retention-')));
    roots.push(root);
    const repo = join(root, 'repo');
    const squashed = join(root, 'squashed');
    const unmerged = join(root, 'unmerged');
    const remoteUrl = 'https://example.invalid/fixture.git';
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    git(root, 'init', '-b', 'main', repo);
    git(repo, 'config', 'user.name', 'Fixture');
    git(repo, 'config', 'user.email', 'fixture@example.invalid');
    git(repo, 'commit', '--allow-empty', '-m', 'initial');
    git(repo, 'remote', 'add', 'origin', remoteUrl);
    for (const [path, branch] of [[squashed, 'squashed'], [unmerged, 'unmerged']] as const) {
        git(repo, 'worktree', 'add', '-b', branch, path);
        await writeFile(join(path, branch), branch + '\n');
        git(path, 'add', branch);
        git(path, 'commit', '-m', branch);
    }
    git(repo, 'merge', '--squash', 'squashed');
    git(repo, 'commit', '-m', 'integrate squashed');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'main');
    expect(git(repo, 'for-each-ref', 'refs/remotes/origin/HEAD')).toBe('');

    await runWithRealGitScmRuntime(async () => {
        const enrich = () => readWorktreeStatusEnrichmentForPaths({ worktreePaths: [squashed, unmerged] });
        const readBranches = async () => (await readGitRetentionFacts(repo, repo))?.losses?.unpushedBranches;
        const refusedBranches = [{ name: 'squashed', ahead: 1 }, { name: 'unmerged', ahead: 1 }];
        expect((await enrich())[0]?.mergedIntoDefault).toBeUndefined();
        expect(await readBranches()).toEqual(refusedBranches);

        git(repo, 'config', '--local', 'init.defaultBranch', 'main');
        expect(await enrich()).toMatchObject([
            { path: squashed, mergeStatus: 'merged_patch_id', mergedIntoDefault: true, mergedByPatchId: true },
            { path: unmerged, mergeStatus: 'unmerged', mergedIntoDefault: false, mergedByPatchId: false },
        ]);
        expect(await readBranches()).toEqual([
            { name: 'squashed', ahead: 1, mergedByPatchId: true },
            { name: 'unmerged', ahead: 1 },
        ]);

        const removeArchived = (path: string, branch: string) => gitWorktreeRemoveArchivedClean({
            context: { cwd: repo, projectKey: repo, detection: { isRepo: true, rootPath: repo, mode: '.git' },
                beforeFilesystemMutation: async () => {} },
            request: { worktreePath: path, expectedBranchName: branch, expectedRemoteUrl: remoteUrl },
        });
        expect(await removeArchived(unmerged, 'unmerged')).toEqual({ status: 'retained', reason: 'unpublished_commits' });
        await writeFile(join(squashed, 'squashed'), 'uncommitted\n');
        expect(await removeArchived(squashed, 'squashed')).toEqual({ status: 'retained', reason: 'changed_files' });
    });
});
