import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { GIT_WORKTREE_CHANGES_STATUS_ARGS } from '@happier-dev/plugin-sdk/scm/git';
import { afterEach, describe, expect, it } from 'vitest';

import { getGitWorktreesEnrichment } from './repository.js';
import { readWorktreeStatusEnrichmentForPaths } from './worktreeStatusEnricher.js';
import { createRealGitScmBackendRuntimeServices, runWithGitScmCommandRunner, runWithRealGitScmRuntime } from './testkit/scmRuntime.test-support.js';

const roots: string[] = [];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

/** A linked worktree with every kind of change Git's default listing groups or hides. */
async function fixture() {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-change-count-')));
    roots.push(root);
    const repo = join(root, 'repo');
    await mkdir(join(repo, 'src'), { recursive: true });
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.name', 'Change count fixture');
    git(repo, 'config', 'user.email', 'changes@example.invalid');
    await writeFile(join(repo, '.gitignore'), '*.log\ncache/\n');
    await writeFile(join(repo, 'file'), 'original');
    await writeFile(join(repo, 'moved'), 'moved content\n'.repeat(20));
    await writeFile(join(repo, 'src', 'keep'), 'tracked');
    git(repo, 'add', '.');
    git(repo, 'commit', '-m', 'initial');
    const path = join(root, 'linked');
    git(repo, 'worktree', 'add', '-b', 'linked', path);
    // A gitlink sorts first, so the index read can't stop at it while a directory is still unanswered.
    await mkdir(join(path, 'a-module'));
    git(path, 'update-index', '--add', '--cacheinfo', `160000,${git(path, 'rev-parse', 'HEAD').trim()},a-module`);
    await writeFile(join(path, 'file'), 'edited');
    await writeFile(join(path, 'staged'), 'new');
    git(path, 'add', 'staged');
    git(path, 'mv', 'moved', 'renamed');
    await writeFile(join(path, 'loose'), 'untracked at the root');
    await mkdir(join(path, 'fresh', 'deep'), { recursive: true });
    await writeFile(join(path, 'fresh', 'one'), '1');
    await writeFile(join(path, 'fresh', 'deep', 'two'), '2');
    await writeFile(join(path, 'src', 'extra'), 'untracked beside a tracked file');
    await mkdir(join(path, 'src', 'new', 'inner'), { recursive: true });
    await writeFile(join(path, 'src', 'new', 'inner', 'three'), '3');
    await writeFile(join(path, 'debug.log'), 'ignored');
    await mkdir(join(path, 'only-ignored', 'cache'), { recursive: true });
    await writeFile(join(path, 'only-ignored', 'cache', 'x'), 'ignored');
    await writeFile(join(path, 'only-ignored', 'trace.log'), 'ignored');
    await mkdir(join(path, 'nested'));
    git(join(path, 'nested'), 'init', '-q');
    await writeFile(join(path, 'nested', 'inside'), 'not listed');
    return { repo, path };
}

/** Each entry of Git's default listing is one change; a rename's original path follows it. */
function defaultListingCount(path: string): number {
    const records = git(path, 'status', '--porcelain', '-z').split('\0').filter(Boolean);
    let count = 0;
    for (let index = 0; index < records.length; index += 1, count += 1) if (/[RC]/u.test(records[index]!.slice(0, 2))) index += 1;
    return count;
}

async function enrich(repo: string, path: string, gitWorktreeChangeStatuses?: ReadonlyMap<string, string>) {
    const statuses: { cwd: string; args: readonly string[] }[] = [];
    const real = createRealGitScmBackendRuntimeServices();
    const response = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async input => {
        const statusIndex = input.args.indexOf('status');
        if (statusIndex >= 0) statuses.push({ cwd: input.cwd, args: input.args.slice(statusIndex) });
        return 'stdoutConsumer' in input ? real.runCommandStreaming!(input) : real.runCommand(input);
    }, () => getGitWorktreesEnrichment({
        context: { cwd: repo, projectKey: repo, detection: { isRepo: true, rootPath: repo, mode: '.git' } },
        request: { worktreePaths: [path] },
        gitWorktreeChangeStatuses,
    })));
    return { entry: response.worktrees?.[0], statuses };
}

describe('worktree change count', { timeout: 60_000 }, () => {
    it('counts from the status the host already read, the way Git lists changes by default', async () => {
        const { repo, path } = await fixture();
        const listed = git(path, ...GIT_WORKTREE_CHANGES_STATUS_ARGS);
        const { entry, statuses } = await enrich(repo, path, new Map([[path, listed]]));

        expect(statuses).toEqual([]);
        expect(entry?.changeCount).toBe(defaultListingCount(path));
        // file, staged, renamed, a-module, loose, fresh/, src/extra, src/new/, nested/
        expect(entry?.changeCount).toBe(9);
        expect(entry?.hasSubmodules).toBe(true);
    });

    it('counts the main checkout from the one complete listing its loss facts read', async () => {
        const { repo, path } = await fixture();
        await writeFile(join(repo, 'file'), 'edited in main');
        await mkdir(join(repo, 'drafts', 'deep'), { recursive: true });
        await writeFile(join(repo, 'drafts', 'one'), '1');
        await writeFile(join(repo, 'drafts', 'deep', 'two'), '2');
        git(path, 'update-index', '--skip-worktree', 'src/keep');
        await writeFile(join(path, 'src', 'keep'), 'edited despite skip-worktree');
        const { entry, statuses } = await enrich(repo, repo);

        // The main checkout's losses also cover its linked worktree; each checkout is listed once.
        expect(statuses).toEqual([repo, path].map(cwd => ({ cwd, args: [...GIT_WORKTREE_CHANGES_STATUS_ARGS] })));
        expect(entry?.changeCount).toBe(defaultListingCount(repo));
        expect(entry?.changeCount).toBe(2);
        expect(entry?.retention?.losses?.changes).toContainEqual({ path: 'src/keep', untracked: false, worktreePath: path });
        expect(entry?.retention?.losses?.changes.filter(change => change.worktreePath === repo)).toEqual([
            { path: 'file', untracked: false, worktreePath: repo },
            { path: 'drafts/deep/two', untracked: true, worktreePath: repo },
            { path: 'drafts/one', untracked: true, worktreePath: repo },
        ]);
    });

    it('counts a summary from the host status when no untracked directory needs the index', async () => {
        const { repo } = await fixture();
        await writeFile(join(repo, 'file'), 'edited in main');
        await writeFile(join(repo, 'loose'), 'untracked at the root');
        const listed = git(repo, ...GIT_WORKTREE_CHANGES_STATUS_ARGS);
        const [entry] = await runWithRealGitScmRuntime(() => readWorktreeStatusEnrichmentForPaths({
            worktreePaths: [repo], detail: 'summary', listedStatuses: new Map([[repo, listed]]),
        }));

        expect(entry?.changeCount).toBe(defaultListingCount(repo));
        expect(entry?.changeCount).toBe(2);
    });

    it('counts the same with one status read of its own when the host has none', async () => {
        const { repo, path } = await fixture();
        const { entry, statuses } = await enrich(repo, path);

        expect(statuses).toHaveLength(1);
        expect(entry?.changeCount).toBe(defaultListingCount(path));
        expect(entry?.hasSubmodules).toBe(true);
    });
});
