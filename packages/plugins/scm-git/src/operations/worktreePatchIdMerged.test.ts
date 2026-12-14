import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createGitBackend } from '../backend.js';
import {
    runWithGitScmCommandRunner,
    runWithRealGitScmRuntime,
} from '../testkit/scmRuntime.test-support.js';
import { readWorktreeStatusEnrichmentForPaths } from '../worktreeStatusEnricher.js';
import { readGitRetentionFacts } from './worktreeRetentionFacts.js';
import { detectPatchIdMergedInBase } from './worktreePatchIdMerged.js';

const roots: string[] = [];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

afterEach(async () => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function createRepoWithRemoteFixture() {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-patch-id-')));
    roots.push(root);
    const remote = join(root, 'remote.git');
    const repo = join(root, 'repo');
    await mkdir(repo);
    git(root, 'init', '--bare', remote);
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 'Fixture');
    git(repo, 'config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(repo, 'base.txt'), 'line-1\n');
    await writeFile(join(repo, 'other.txt'), 'other-1\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'initial');
    git(repo, 'remote', 'add', 'origin', `file://${remote}`);
    git(repo, 'push', '-u', 'origin', 'main');
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    return { root, remote, repo };
}

describe('git patch-id squash/rebase-merged detection', () => {
    it('detects a multi-commit squash-merged branch even after unrelated commits on base', async () => {
        const { repo, root } = await createRepoWithRemoteFixture();
        const worktree = join(root, 'wt-squash');
        git(repo, 'worktree', 'add', '-b', 'feat-squash', worktree, 'main');

        await writeFile(join(worktree, 'feature.txt'), 'part-1\n');
        git(worktree, 'add', 'feature.txt');
        git(worktree, 'commit', '-m', 'feat part 1');

        await writeFile(join(worktree, 'feature.txt'), 'part-1\npart-2\n');
        git(worktree, 'add', 'feature.txt');
        git(worktree, 'commit', '-m', 'feat part 2');

        // Advance main with an unrelated commit before squash-merging
        await writeFile(join(repo, 'other.txt'), 'other-2\n');
        git(repo, 'add', 'other.txt');
        git(repo, 'commit', '-m', 'unrelated main commit');

        git(repo, 'merge', '--squash', 'feat-squash');
        git(repo, 'commit', '-m', 'feat: squash merged');
        git(repo, 'push', 'origin', 'main');

        const result = await runWithRealGitScmRuntime(() =>
            detectPatchIdMergedInBase({ cwd: worktree, baseRef: 'origin/main' }),
        );
        expect(result).toEqual({
            mergedByPatchId: true,
            mergeStatus: 'merged_patch_id',
        });

        const [facts] = await runWithRealGitScmRuntime(() =>
            readWorktreeStatusEnrichmentForPaths({ worktreePaths: [worktree] }),
        );
        expect(facts).toMatchObject({
            mergedIntoDefault: true,
            mergedByPatchId: true,
            mergeStatus: 'merged_patch_id',
        });
    });

    it('matches a rename, mode and whitespace squash reachable through a base-side merge', async () => {
        const { repo, root } = await createRepoWithRemoteFixture();
        const feature = join(root, 'wt-feature');
        const landedSide = join(root, 'wt-landed-side');
        const contents = 'baseline line\n'.repeat(32);
        await writeFile(join(repo, 'base.txt'), contents);
        git(repo, 'commit', '-am', 'expand base fixture');
        git(repo, 'worktree', 'add', '-b', 'feat-rename-mode', feature, 'main');
        git(repo, 'worktree', 'add', '-b', 'landed-side', landedSide, 'main');

        git(feature, 'mv', 'base.txt', 'renamed.txt');
        git(feature, 'update-index', '--chmod=+x', 'renamed.txt');
        git(feature, 'commit', '-m', 'rename and mode change');
        await writeFile(join(feature, 'renamed.txt'), `${contents}  whitespace change\n`);
        git(feature, 'add', 'renamed.txt');
        git(feature, 'update-index', '--chmod=+x', 'renamed.txt');
        git(feature, 'commit', '-m', 'add an indented line');
        git(landedSide, 'merge', '--squash', 'feat-rename-mode');
        git(landedSide, 'commit', '-m', 'squash the feature on the base side');
        git(repo, 'merge', '--no-ff', 'landed-side', '-m', 'merge the side into main');
        git(repo, 'push', 'origin', 'main');

        const detect = () => runWithRealGitScmRuntime(() =>
            detectPatchIdMergedInBase({ cwd: feature, baseRef: 'origin/main' }));
        await expect(detect()).resolves.toEqual({ mergedByPatchId: true, mergeStatus: 'merged_patch_id' });

        await writeFile(join(feature, 'renamed.txt'), `${contents}  different content\n`);
        git(feature, 'add', 'renamed.txt');
        git(feature, 'update-index', '--chmod=+x', 'renamed.txt');
        git(feature, 'commit', '-m', 'unlanded follow-up');
        await expect(detect()).resolves.toEqual({ mergedByPatchId: false, mergeStatus: 'unmerged' });
    });

    it('detects a rebase-merged multi-commit branch with rewritten SHAs', async () => {
        const { repo, root } = await createRepoWithRemoteFixture();
        const worktree = join(root, 'wt-rebase');
        git(repo, 'worktree', 'add', '-b', 'feat-rebase', worktree, 'main');

        await writeFile(join(worktree, 'a.txt'), 'alpha\n');
        git(worktree, 'add', 'a.txt');
        git(worktree, 'commit', '-m', 'add alpha');
        const sha1 = git(worktree, 'rev-parse', 'HEAD');

        await writeFile(join(worktree, 'b.txt'), 'beta\n');
        git(worktree, 'add', 'b.txt');
        git(worktree, 'commit', '-m', 'add beta');
        const sha2 = git(worktree, 'rev-parse', 'HEAD');

        // Advance main with an unrelated commit, then replay commits onto main (simulating rebase-merge)
        await writeFile(join(repo, 'other.txt'), 'other-3\n');
        git(repo, 'add', 'other.txt');
        git(repo, 'commit', '-m', 'unrelated main commit');
        git(repo, 'cherry-pick', sha1, sha2);
        git(repo, 'push', 'origin', 'main');

        const result = await runWithRealGitScmRuntime(() =>
            detectPatchIdMergedInBase({ cwd: worktree, baseRef: 'origin/main' }),
        );
        expect(result).toEqual({
            mergedByPatchId: true,
            mergeStatus: 'merged_patch_id',
        });

        const [facts] = await runWithRealGitScmRuntime(() =>
            readWorktreeStatusEnrichmentForPaths({ worktreePaths: [worktree] }),
        );
        expect(facts).toMatchObject({
            mergedIntoDefault: true,
            mergedByPatchId: true,
            mergeStatus: 'merged_patch_id',
        });
    });

    it('reports genuinely unmerged and partially landed branches as unmerged', async () => {
        const { repo, root } = await createRepoWithRemoteFixture();
        const worktree = join(root, 'wt-unmerged');
        git(repo, 'worktree', 'add', '-b', 'feat-unmerged', worktree, 'main');

        await writeFile(join(worktree, 'a.txt'), 'alpha\n');
        git(worktree, 'add', 'a.txt');
        git(worktree, 'commit', '-m', 'first commit');
        const sha1 = git(worktree, 'rev-parse', 'HEAD');

        await writeFile(join(worktree, 'b.txt'), 'unlanded\n');
        git(worktree, 'add', 'b.txt');
        git(worktree, 'commit', '-m', 'second commit not landed');

        // Cherry-pick only the first commit onto main
        git(repo, 'cherry-pick', sha1);
        git(repo, 'push', 'origin', 'main');

        const result = await runWithRealGitScmRuntime(() =>
            detectPatchIdMergedInBase({ cwd: worktree, baseRef: 'origin/main' }),
        );
        expect(result).toEqual({
            mergedByPatchId: false,
            mergeStatus: 'unmerged',
        });

        const [facts] = await runWithRealGitScmRuntime(() =>
            readWorktreeStatusEnrichmentForPaths({ worktreePaths: [worktree] }),
        );
        expect(facts).toMatchObject({
            mergedIntoDefault: false,
            mergedByPatchId: false,
            mergeStatus: 'unmerged',
        });
    });

    it('reports unmerged and protects archive cleanup when side commits are cherry-picked but a merge commit carries unlanded merge-resolution work', async () => {
        const removeArchivedClean = (input: Parameters<NonNullable<ReturnType<typeof createGitBackend>['worktreeRemoveArchivedClean']>>[0]) =>
            createGitBackend().worktreeRemoveArchivedClean?.(input) ?? Promise.resolve({ status: 'unavailable' as const });

        const { repo, root } = await createRepoWithRemoteFixture();

        // Create two independent side branches from main
        git(repo, 'checkout', '-b', 'side-a', 'main');
        await writeFile(join(repo, 'side-a.txt'), 'from side a\n');
        git(repo, 'add', 'side-a.txt');
        git(repo, 'commit', '-m', 'side a commit');
        const shaA = git(repo, 'rev-parse', 'HEAD');

        git(repo, 'checkout', '-b', 'side-b', 'main');
        await writeFile(join(repo, 'side-b.txt'), 'from side b\n');
        git(repo, 'add', 'side-b.txt');
        git(repo, 'commit', '-m', 'side b commit');
        const shaB = git(repo, 'rev-parse', 'HEAD');

        // Cherry-pick both side commits onto main so `git cherry origin/main HEAD` marks both as `- `
        git(repo, 'checkout', 'main');
        git(repo, 'cherry-pick', shaA, shaB);
        git(repo, 'push', 'origin', 'main');

        // Create a feature worktree from side-a and merge side-b with an additional merge-only resolution file
        const worktree = join(root, 'wt-merge-resolution');
        git(repo, 'worktree', 'add', '-b', 'feat-merge-resolution', worktree, 'side-a');
        git(worktree, 'merge', '--no-commit', '--no-ff', 'side-b');
        await writeFile(join(worktree, 'merge-resolution.txt'), 'important unlanded merge resolution\n');
        git(worktree, 'add', 'merge-resolution.txt');
        git(worktree, 'commit', '-m', 'merge side-b with resolution');

        const result = await runWithRealGitScmRuntime(() =>
            detectPatchIdMergedInBase({ cwd: worktree, baseRef: 'origin/main' }),
        );
        expect(result).toEqual({
            mergedByPatchId: false,
            mergeStatus: 'unmerged',
        });

        git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/repo.git');
        const archiveResult = await runWithRealGitScmRuntime(() => removeArchivedClean({
            context: {
                cwd: repo,
                projectKey: repo,
                detection: { isRepo: true, rootPath: repo, mode: '.git' as const },
                beforeFilesystemMutation: async () => {},
            },
            request: {
                worktreePath: worktree,
                expectedBranchName: 'feat-merge-resolution',
                expectedRemoteUrl: 'https://github.com/acme/repo.git',
            },
        }));
        expect(archiveResult).toEqual({ status: 'retained', reason: 'unpublished_commits' });
        await expect(access(worktree)).resolves.toBeUndefined();
    });

    it('runs zero patch-id or cherry commands when standard ancestry already proves merged', async () => {
        const { repo, root } = await createRepoWithRemoteFixture();
        const worktree = join(root, 'wt-normal');
        git(repo, 'worktree', 'add', '-b', 'feat-normal', worktree, 'main');

        await writeFile(join(worktree, 'normal.txt'), 'merged normally\n');
        git(worktree, 'add', 'normal.txt');
        git(worktree, 'commit', '-m', 'normal commit');
        git(repo, 'merge', '--ff-only', 'feat-normal');
        git(repo, 'push', 'origin', 'main');

        const invokedArgs: string[][] = [];
        const [facts] = await runWithGitScmCommandRunner(async (input) => {
            invokedArgs.push(input.args);
            const stdout = execFileSync(input.command, input.args, {
                cwd: input.cwd,
                input: input.stdin,
                encoding: 'utf8',
                stdio: ['pipe', 'pipe', 'pipe'],
            });
            return { success: true, stdout, stderr: '', exitCode: 0 };
        }, () => readWorktreeStatusEnrichmentForPaths({ worktreePaths: [worktree] }));

        expect(facts).toMatchObject({
            mergedIntoDefault: true,
            mergedByPatchId: false,
            mergeStatus: 'merged_ancestry',
        });
        expect(invokedArgs.some((args) => args.includes('patch-id') || args.includes('cherry'))).toBe(false);
    });

    it('allows archivedCleanWorktree to remove squash-merged and rebase-merged clean worktrees while protecting dirty or unmerged ones', async () => {
        const removeArchivedClean = (input: Parameters<NonNullable<ReturnType<typeof createGitBackend>['worktreeRemoveArchivedClean']>>[0]) =>
            createGitBackend().worktreeRemoveArchivedClean?.(input) ?? Promise.resolve({ status: 'unavailable' as const });

        const { repo, root } = await createRepoWithRemoteFixture();
        const wtSquash = join(root, 'wt-archive-squash');
        const wtDirtySquash = join(root, 'wt-archive-dirty');
        git(repo, 'worktree', 'add', '-b', 'session-squash', wtSquash, 'main');
        git(repo, 'worktree', 'add', '-b', 'session-dirty', wtDirtySquash, 'main');

        await writeFile(join(wtSquash, 'sq.txt'), 'squashed change\n');
        git(wtSquash, 'add', 'sq.txt');
        git(wtSquash, 'commit', '-m', 'squash commit');

        await writeFile(join(wtDirtySquash, 'sq-dirty.txt'), 'squashed dirty\n');
        git(wtDirtySquash, 'add', 'sq-dirty.txt');
        git(wtDirtySquash, 'commit', '-m', 'dirty branch commit');
        await writeFile(join(wtDirtySquash, 'untracked.txt'), 'do not lose me\n');

        git(repo, 'merge', '--squash', 'session-squash');
        git(repo, 'commit', '-m', 'squash session-squash');
        git(repo, 'merge', '--squash', 'session-dirty');
        git(repo, 'commit', '-m', 'squash session-dirty');
        git(repo, 'push', 'origin', 'main');
        git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/repo.git');

        const context = {
            cwd: repo,
            projectKey: repo,
            detection: { isRepo: true, rootPath: repo, mode: '.git' as const },
            beforeFilesystemMutation: async () => {},
        };

        const cleanResult = await runWithRealGitScmRuntime(() => removeArchivedClean({
            context,
            request: {
                worktreePath: wtSquash,
                expectedBranchName: 'session-squash',
                expectedRemoteUrl: 'https://github.com/acme/repo.git',
            },
        }));
        expect(cleanResult).toEqual({ status: 'removed' });
        await expect(access(wtSquash)).rejects.toMatchObject({ code: 'ENOENT' });

        const dirtyResult = await runWithRealGitScmRuntime(() => removeArchivedClean({
            context,
            request: {
                worktreePath: wtDirtySquash,
                expectedBranchName: 'session-dirty',
                expectedRemoteUrl: 'https://github.com/acme/repo.git',
            },
        }));
        expect(dirtyResult).toEqual({ status: 'retained', reason: 'changed_files' });
        await expect(access(wtDirtySquash)).resolves.toBeUndefined();
    });

    it('keeps squash-merged branches visible in readGitRetentionFacts unpushedBranches with advisory mergedByPatchId: true', async () => {
        const { repo } = await createRepoWithRemoteFixture();
        git(repo, 'checkout', '-b', 'branch-squashed', 'main');
        await writeFile(join(repo, 'squashed.txt'), 'content\n');
        git(repo, 'add', 'squashed.txt');
        git(repo, 'commit', '-m', 'will be squashed');

        git(repo, 'checkout', '-b', 'branch-unmerged', 'main');
        await writeFile(join(repo, 'unmerged.txt'), 'still local\n');
        git(repo, 'add', 'unmerged.txt');
        git(repo, 'commit', '-m', 'not landed');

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

    it('does not impose an arbitrary --max-count=500 cap on git log patch-id scan', async () => {
        const { repo, root } = await createRepoWithRemoteFixture();
        const worktree = join(root, 'wt-bounded-log');
        git(repo, 'worktree', 'add', '-b', 'feat-bounded-log', worktree, 'main');

        await writeFile(join(worktree, 'bounded.txt'), 'bounded change 1\n');
        git(worktree, 'add', 'bounded.txt');
        git(worktree, 'commit', '-m', 'bounded commit 1');

        await writeFile(join(worktree, 'bounded.txt'), 'bounded change 1\nbounded change 2\n');
        git(worktree, 'add', 'bounded.txt');
        git(worktree, 'commit', '-m', 'bounded commit 2');

        git(repo, 'merge', '--squash', 'feat-bounded-log');
        git(repo, 'commit', '-m', 'squash feat-bounded-log');
        git(repo, 'push', 'origin', 'main');

        const invokedArgs: string[][] = [];
        const result = await runWithGitScmCommandRunner(async (input) => {
            invokedArgs.push(input.args);
            const stdout = execFileSync(input.command, input.args, {
                cwd: input.cwd,
                input: input.stdin,
                encoding: 'utf8',
                stdio: ['pipe', 'pipe', 'pipe'],
            });
            return { success: true, stdout, stderr: '', exitCode: 0 };
        }, () => detectPatchIdMergedInBase({ cwd: worktree, baseRef: 'origin/main' }));

        expect(result).toEqual({
            mergedByPatchId: true,
            mergeStatus: 'merged_patch_id',
        });
        const logArgs = invokedArgs.find((args) => args[0] === 'log');
        expect(logArgs).toBeDefined();
        expect(logArgs).not.toContain('--max-count=500');
    });

    it('still detects a squash-merged branch after more than 500 subsequent commits on base', async () => {
        const { repo, root } = await createRepoWithRemoteFixture();
        const worktree = join(root, 'wt-squash-old');
        git(repo, 'worktree', 'add', '-b', 'feat-squash-old', worktree, 'main');

        await writeFile(join(worktree, 'feature-old.txt'), 'part-1\npart-2\n');
        git(worktree, 'add', 'feature-old.txt');
        git(worktree, 'commit', '-m', 'feat old');

        git(repo, 'merge', '--squash', 'feat-squash-old');
        git(repo, 'commit', '-m', 'feat: squash merged old');

        // Add 505 later commits on main via git fast-import so the squash commit sits beyond the former 500-commit cap.
        const treeSha = git(repo, 'rev-parse', 'HEAD^{tree}');
        let parentSha = git(repo, 'rev-parse', 'HEAD');
        const fastImportLines: string[] = [];
        for (let index = 0; index < 505; index += 1) {
            const stamp = 1_700_000_000 + index;
            fastImportLines.push(
                'commit refs/heads/main',
                `mark :${index + 1}`,
                `committer Fixture <fixture@example.invalid> ${stamp} +0000`,
                `data ${`later-${index}\n`.length}`,
                `later-${index}`,
                `from ${index === 0 ? parentSha : `:${index}`}`,
                `M 040000 ${treeSha} ""`,
                '',
            );
        }
        execFileSync('git', ['fast-import', '--quiet'], {
            cwd: repo,
            input: fastImportLines.join('\n'),
            encoding: 'utf8',
        });
        git(repo, 'reset', '--hard', 'refs/heads/main');
        git(repo, 'push', 'origin', 'main');

        const result = await runWithRealGitScmRuntime(() =>
            detectPatchIdMergedInBase({ cwd: worktree, baseRef: 'origin/main' }),
        );
        expect(result).toEqual({
            mergedByPatchId: true,
            mergeStatus: 'merged_patch_id',
        });

        // Unmerged control branch sharing the same distant base remains unmerged.
        const unmergedWorktree = join(root, 'wt-unmerged-old');
        git(repo, 'worktree', 'add', '-b', 'feat-unmerged-old', unmergedWorktree, 'feat-squash-old~1');
        await writeFile(join(unmergedWorktree, 'unmerged.txt'), 'never landed\n');
        git(unmergedWorktree, 'add', 'unmerged.txt');
        git(unmergedWorktree, 'commit', '-m', 'unmerged work');
        const unmergedResult = await runWithRealGitScmRuntime(() =>
            detectPatchIdMergedInBase({ cwd: unmergedWorktree, baseRef: 'origin/main' }),
        );
        expect(unmergedResult).toEqual({
            mergedByPatchId: false,
            mergeStatus: 'unmerged',
        });
    });

    it('reuses cached base patch-ids across multiple unpushed branches sharing a merge-base in readGitRetentionFacts', async () => {
        const { repo } = await createRepoWithRemoteFixture();
        git(repo, 'checkout', '-b', 'branch-a', 'main');
        await writeFile(join(repo, 'a.txt'), 'branch-a\n');
        git(repo, 'add', 'a.txt');
        git(repo, 'commit', '-m', 'branch a commit');

        git(repo, 'checkout', '-b', 'branch-b', 'main');
        await writeFile(join(repo, 'b.txt'), 'branch-b\n');
        git(repo, 'add', 'b.txt');
        git(repo, 'commit', '-m', 'branch b commit');

        git(repo, 'checkout', 'main');
        await writeFile(join(repo, 'other.txt'), 'advance main\n');
        git(repo, 'add', 'other.txt');
        git(repo, 'commit', '-m', 'advance main');
        git(repo, 'push', 'origin', 'main');

        const invokedArgs: string[][] = [];
        const retention = await runWithGitScmCommandRunner(async (input) => {
            invokedArgs.push(input.args);
            const stdout = execFileSync(input.command, input.args, {
                cwd: input.cwd,
                input: input.stdin,
                encoding: 'utf8',
                stdio: ['pipe', 'pipe', 'pipe'],
            });
            return { success: true, stdout, stderr: '', exitCode: 0 };
        }, () => readGitRetentionFacts(repo, repo));

        expect(retention?.kind).toBe('main');
        expect(retention?.losses?.unpushedBranches.map((b) => b.name).sort()).toEqual(['branch-a', 'branch-b']);
        // Both branches share the same merge-base with origin/main, so `git log --no-merges --max-count=500 -p` runs once!
        const logCalls = invokedArgs.filter((args) => args[0] === 'log');
        expect(logCalls).toHaveLength(1);
    });
});
