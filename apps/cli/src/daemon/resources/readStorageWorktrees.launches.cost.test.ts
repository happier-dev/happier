import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { ScmPullRequestListResponse } from '@happier-dev/protocol';
import type { ScmPullRequestSummary } from '@happier-dev/protocol/scm';
import { createGitScmBackendRuntimeRegistration } from '../../../../../packages/plugins/scm-git/src/backend';
import { createGithubScmHostingProviderAdapter } from '../../../../../packages/plugins/scm-github/src/adapter';
import { createScmHostingProviderRegistry } from '@/scm/hostingProviders/registry';
import { createRegisteredScmBackendAdapter } from '@/scm/pluginBackends/registeredScmBackendAdapter';
import { createScmBackendRegistry } from '@/scm/registry';
import { runScmRoute } from '@/scm/rpc/dispatch';
import { createHostScmCommandRunner, runWithScmCommandRunner, type ScmCommandInput, type ScmCommandRunner } from '@/scm/runtime';
import { canonicalAbsolutePathsEqual } from '@/utils/path/expandHomeDirPath';
import { readStorageWorktreeItems } from '@/storage/categories/worktrees';
import { readStorageWorktrees } from './readStorageWorktrees';

const WORKTREES = 16;
const roots: string[] = [];
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture() {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-storage-launches-')));
    roots.push(root);
    git(root, 'init', '-b', 'main');
    git(root, 'config', 'user.name', 'Storage launches fixture');
    git(root, 'config', 'user.email', 'storage@example.invalid');
    await writeFile(join(root, '.gitignore'), '.dev/\n');
    await writeFile(join(root, 'file'), 'original');
    git(root, 'add', '.');
    git(root, 'commit', '-m', 'initial');
    const paths: string[] = [];
    for (let index = 0; index < WORKTREES; index++) {
        const path = join(root, '.dev', 'worktree', `w${index}`);
        git(root, 'worktree', 'add', '-b', `b${index}`, path);
        await writeFile(join(path, `own-${index}`), String(index));
        git(path, 'add', '.');
        git(path, 'commit', '-m', `own ${index}`);
        paths.push(path);
    }
    // w3 has an edit, a loose file and an untracked directory Git lists once.
    await writeFile(join(paths[3]!, 'file'), 'edited');
    await writeFile(join(paths[3]!, 'loose'), 'untracked');
    await mkdir(join(paths[3]!, 'fresh', 'deep'), { recursive: true });
    await writeFile(join(paths[3]!, 'fresh', 'one'), '1');
    await writeFile(join(paths[3]!, 'fresh', 'deep', 'two'), '2');
    // w4 is sparse: Git gives it a configuration of its own that names no branch or remote.
    git(paths[4]!, 'sparse-checkout', 'set', '--no-cone', '/*');
    // b0 landed on main with a different commit, so only its patch proves the merge.
    git(root, 'cherry-pick', 'b0');
    git(root, 'commit', '--amend', '-m', 'landed own 0');
    git(root, 'remote', 'add', 'origin', 'https://github.com/example/fixture.git');
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');

    const registration = createGitScmBackendRuntimeRegistration();
    const hosting = createScmHostingProviderRegistry({
        providers: [{ id: 'github', pluginId: 'happier.scm.forge.github', kind: 'github', displayName: 'GitHub', capabilities: ['detect', 'pullRequest'] }],
        runtimeRegistrations: [{ pluginId: 'happier.scm.forge.github', occurrenceId: 'storage-launches', registration: { id: 'github', adapter: {
            routing: createGithubScmHostingProviderAdapter(),
            // The forge's network answer is the external boundary; registry, cache and projection stay real.
            pullRequests: {
                getPullRequestAuthProfileKey: () => 'fixture-profile',
                listPullRequests: async ({ provider, head }): Promise<readonly ScmPullRequestSummary[]> => head === 'b1' ? [{ provider, number: 7,
                    title: 'Open change', url: 'https://github.com/example/fixture/pull/7', baseBranch: 'main', headBranch: 'b1', state: 'open' }] : [],
                getPullRequest: async () => null,
                createPullRequest: async () => { throw new Error('not used'); },
            },
        } } }],
    });
    const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
        definition: { id: 'git', kind: 'git' }, qualifiedId: 'happier.scm.git/git',
        executableDefinition: registration.runtime!, registration,
        hostingProviderRuntimeServices: { resolveScmHostingProviderRegistry: async () => hosting },
    })]);
    const listPullRequests = (cwd: string) => runScmRoute({ request: { cwd }, workingDirectory: cwd, registry,
        onNonRepository: (): ScmPullRequestListResponse => ({ success: false, error: 'not a repository' }),
        runWithBackend: ({ context, selection }) => selection.backend.pullRequestList!({ context, request: { cwd, state: 'open' } }) });
    const find = <T extends { path: string }>(items: readonly T[], path: string) => items.find(item => canonicalAbsolutePathsEqual(item.path, path));
    return { root, paths, registry, listPullRequests, find };
}

const host = createHostScmCommandRunner({
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, workspaceRoots: [] }) },
    isCurrent: () => true,
});
const isFingerprint = ({ args }: ScmCommandInput) => args.includes('status') && args.includes('--porcelain=v2') && args.includes('--untracked-files=all');

describe('Storage worktree read launches', () => {
    it('can review a main checkout with a missing dependent and fingerprints it again once it returns', async () => {
        const fixture = await realpath(await mkdtemp(join(tmpdir(), 'happier-storage-dependent-')));
        roots.push(fixture);
        const root = join(fixture, 'main');
        const parent = join(fixture, 'linked-parent');
        const linked = join(parent, 'linked');
        const moved = join(parent, 'moved');
        await Promise.all([mkdir(root), mkdir(parent)]);
        git(root, 'init', '-b', 'main');
        git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial');
        git(root, 'worktree', 'add', '-b', 'linked', linked);
        const registration = createGitScmBackendRuntimeRegistration();
        const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' },
            qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration,
        })]);
        const readMain = async () => (await runWithScmCommandRunner(host, () => readStorageWorktrees({
            cwds: [root], registry,
        }))).find(worktree => worktree.path === root);

        await rename(linked, moved);
        const missing = await readMain();
        expect(missing?.facts?.retention?.losses?.dependentWorktrees).toEqual([linked]);
        expect(missing?.fingerprint).toMatch(/^sha256:/u);

        await rename(moved, linked);
        await writeFile(join(linked, 'local.txt'), 'local change');
        const present = await readMain();
        expect(present?.fingerprint).toMatch(/^sha256:/u);
        expect(present?.fingerprint).not.toBe(missing?.fingerprint);
        expect(present?.facts?.retention?.losses?.changes).toContainEqual({
            worktreePath: linked, path: 'local.txt', untracked: true,
        });

        if (process.platform !== 'win32' && process.getuid?.() !== 0) {
            await chmod(parent, 0o000);
            try {
                const unreadable = await readMain();
                expect(unreadable?.isMain).toBe(true);
                expect(unreadable?.facts?.retention).toBeUndefined();
            } finally {
                await chmod(parent, 0o700);
            }
        }
    });

    it.each([2, 20])('lists the detached-only commits once in the main checkout losses across %i worktrees', async worktreeCount => {
        const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-storage-detached-')));
        roots.push(root);
        git(root, 'init', '-b', 'main');
        git(root, 'config', 'user.name', 'Fixture');
        git(root, 'config', 'user.email', 'fixture@example.invalid');
        await writeFile(join(root, '.gitignore'), '.dev/\n');
        git(root, 'add', '.');
        git(root, 'commit', '-m', 'Initial');
        git(root, 'update-ref', 'refs/remotes/origin/main', 'main');

        const publishedBase = git(root, 'rev-parse', 'main');
        git(root, 'checkout', '--detach', publishedBase);
        git(root, 'commit', '--allow-empty', '-m', 'Shared detached commit');
        const sharedCommit = git(root, 'rev-parse', 'HEAD');
        git(root, 'commit', '--allow-empty', '-m', 'Main detached commit');
        const linkedPaths = Array.from({ length: worktreeCount - 1 }, (_, index) => {
            const path = join(root, '.dev', 'worktree', `linked-${index}`);
            git(root, 'worktree', 'add', '--detach', path, sharedCommit);
            git(path, 'commit', '--allow-empty', '-m', `Linked commit ${index}`);
            return path;
        });
        const registration = createGitScmBackendRuntimeRegistration();
        const registry = createScmBackendRegistry([createRegisteredScmBackendAdapter({
            definition: { id: 'git', kind: 'git' },
            qualifiedId: 'happier.scm.git/git', executableDefinition: registration.runtime!, registration,
        })]);
        const launches: ScmCommandInput[] = [];
        const runner: ScmCommandRunner = command => { launches.push(command); return host(command); };
        const readMainWarnings = async () => {
            const worktrees = await runWithScmCommandRunner(runner, () => readStorageWorktrees({ cwds: [root], registry }));
            const items = await readStorageWorktreeItems({
                deps: { happyHomeDir: root, activeServerDir: root },
                projects: [{ repositoryRoot: root }], worktrees, sessions: [], inUse: { paths: [], reliable: true }, discoveryIssues: [],
            });
            const checkouts = items.filter(item => [root, ...linkedPaths].some(path => canonicalAbsolutePathsEqual(item.path, path)));
            expect.soft(checkouts.map(item => item.worktreeBranch)).toEqual(Array(worktreeCount).fill(null));
            return items.find(item => canonicalAbsolutePathsEqual(item.path, root))?.loses?.filter(reason => reason.code === 'unpushed_commits');
        };

        const detached = await readMainWarnings();
        expect.soft(detached).toEqual([{ code: 'unpushed_commits', detail: { branch: 'HEAD', count: worktreeCount + 1 } }]);
        expect.soft(launches.filter(({ args }) => args[0] === 'rev-list' && args.includes('--branches') && args.includes('--remotes')))
            .toHaveLength(1);

        git(root, 'branch', 'saved', sharedCommit);
        expect.soft(await readMainWarnings()).toEqual([
            { code: 'unpushed_commits', detail: { branch: 'saved', count: 1 } },
            { code: 'unpushed_commits', detail: { branch: 'HEAD', count: worktreeCount } },
        ]);

        // The remote contains the first linked tip by ancestry. Neither that tip nor the
        // earlier shared commit should be counted as detached-only.
        const firstLinked = linkedPaths[0]!;
        const publishedDescendant = git(firstLinked, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'Published descendant');
        git(root, 'update-ref', 'refs/remotes/origin/other', publishedDescendant);
        expect(await readMainWarnings()).toEqual([
            { code: 'unpushed_commits', detail: { branch: 'HEAD', count: worktreeCount - 1 } },
        ]);
    });

    it('reads repository facts and each branch patch once, however many worktrees the repository has', async () => {
        const f = await fixture();
        const globalConfig = join(f.root, '.git', 'global.config');
        const identityConfig = join(f.root, '.git', 'identity.config');
        const folder = f.root.replaceAll('\\', '/');
        git(f.root, 'config', '--file', identityConfig, 'user.email', 'work@example.invalid');
        git(f.root, 'config', '--file', globalConfig, `includeIf.gitdir:${folder}/.path`, identityConfig);
        const gitEnv = { GIT_CONFIG_GLOBAL: globalConfig };
        for (const cwd of [f.root, f.paths[1]!]) {
            const email = execFileSync('git', ['config', '--global', '--includes', '--get', 'user.email'],
                { cwd, encoding: 'utf8', env: { ...process.env, ...gitEnv } }).trim();
            expect(email).toBe('work@example.invalid');
        }
        // Sessions in two worktrees looked up their pull requests; nobody asked for the others.
        for (const path of [f.paths[1]!, f.paths[2]!]) expect(await f.listPullRequests(path)).toMatchObject({ success: true });

        const launches: ScmCommandInput[] = [];
        let fingerprints = 0; let fingerprintPeak = 0;
        const runner: ScmCommandRunner = async command => {
            launches.push(command);
            const configured = { ...command, env: { ...command.env, ...gitEnv } };
            if (!isFingerprint(command)) return host(configured);
            fingerprintPeak = Math.max(fingerprintPeak, ++fingerprints);
            try { return await host(configured); } finally { fingerprints--; }
        };
        const worktrees = await runWithScmCommandRunner(runner, () => readStorageWorktrees({ cwds: [f.root], registry: f.registry }));
        const count = (matches: (args: readonly string[]) => boolean) => launches.filter(({ args }) => matches(args)).length;

        expect(worktrees.length).toBeGreaterThan(WORKTREES);
        // One repository: one full snapshot, one remote list.
        expect(count(args => args[0] === 'status' && args.includes('--show-stash'))).toBe(1);
        expect(count(args => args[0] === 'remote')).toBe(1);
        expect(count(args => args[0] === 'config' && args.includes('--show-scope'))).toBe(1);
        // Each checkout has one status, one submodule index read and one read of paths status skips.
        const perWorktree = launches.filter(({ cwd }) => !canonicalAbsolutePathsEqual(cwd, f.root));
        expect(perWorktree.filter(({ args }) => args.includes('status'))).toHaveLength(WORKTREES);
        expect(perWorktree.filter(({ args }) => args[0] === 'ls-files' && args.includes('--stage'))).toHaveLength(WORKTREES);
        expect(perWorktree.filter(({ args }) => args[0] === 'ls-files' && args.includes('-v'))).toHaveLength(WORKTREES);
        expect(perWorktree).toHaveLength(3 * WORKTREES);
        // SCM counts the same changes Git lists by default, from the status the fingerprint read.
        const listedByDefault = git(f.paths[3]!, 'status', '--porcelain', '-z').split('\0').filter(Boolean);
        expect(listedByDefault).toHaveLength(3);
        expect(f.find(worktrees, f.paths[3]!)?.facts?.changeCount).toBe(listedByDefault.length);
        // Branches are compared together; only the one that landed is compared on its own.
        expect(count(args => args[0] === 'cherry')).toBe(1);
        expect(count(args => ['rev-list', 'merge-base', 'log', 'diff', 'diff-tree', 'for-each-ref'].includes(args[0]!))).toBeLessThan(WORKTREES);
        expect(fingerprintPeak).toBeLessThanOrEqual(4);

        // The narrower reads still carry each worktree's own facts to Storage.
        expect(f.find(worktrees, f.paths[1]!)).toMatchObject({ pullRequestState: 'open', pullRequestNumber: 7, facts: { mergeStatus: 'unmerged' } });
        expect(f.find(worktrees, f.paths[2]!)?.pullRequestState).toBeNull();
        expect(f.find(worktrees, f.paths[3]!)?.pullRequestState).toBeUndefined();
        expect(f.find(worktrees, f.paths[0]!)?.facts).toMatchObject({ mergedIntoDefault: true, mergedByPatchId: true, mergeStatus: 'merged_patch_id' });
        const main = f.find(worktrees, f.root);
        expect(main?.facts?.mergeStatus).toBe('merged_ancestry');
        expect(main?.facts?.retention?.losses?.unpushedBranches.find(branch => branch.name === 'b0')).toEqual({ name: 'b0', ahead: 1, mergedByPatchId: true });
        expect(main?.facts?.retention?.losses?.unpushedBranches.find(branch => branch.name === 'b1')).toEqual({ name: 'b1', ahead: 1 });
        expect(worktrees.every(worktree => worktree.fingerprint)).toBe(true);
    }, 120_000);

    it('finds the fork pull request of a marked worktree with one read of the marks', async () => {
        const f = await fixture();
        git(f.root, 'remote', 'add', 'contributor', 'https://github.com/contributor/fixture.git');
        git(f.root, 'config', 'branch.b5.remote', 'contributor');
        git(f.root, 'config', 'branch.b5.merge', 'refs/heads/b1');
        git(f.root, 'config', 'branch.b5.happierPullRequestBaseRemote', 'origin');
        expect(await f.listPullRequests(f.paths[5]!)).toMatchObject({ success: true });
        const marks: string[] = [];
        const read = () => runWithScmCommandRunner(command => {
            if (command.args[0] === 'config' && /happierPullRequestBaseRemote/i.test(command.args.join(' '))) marks.push(command.cwd);
            return host(command);
        }, () => readStorageWorktrees({ cwds: [f.root], registry: f.registry }));
        expect(f.find(await read(), f.paths[5]!)).toMatchObject({ pullRequestState: 'open', pullRequestNumber: 7 });
        // The main checkout's own snapshot, then all the others together.
        expect(marks).toHaveLength(2);
        git(f.root, 'config', '--add', 'branch.b5.happierPullRequestBaseRemote', '');
        expect(f.find(await read(), f.paths[5]!)?.pullRequestState).toBeUndefined();
    }, 120_000);

    it('finds the pull request of a worktree whose own configuration names the hosted remote', async () => {
        const f = await fixture();
        git(f.root, 'remote', 'set-url', 'origin', join(f.root, 'elsewhere.git'));
        git(f.root, 'config', 'extensions.worktreeConfig', 'true');
        git(f.paths[1]!, 'config', '--worktree', 'remote.forge.url', 'https://github.com/example/fixture.git');
        expect(await f.listPullRequests(f.paths[1]!)).toMatchObject({ success: true });

        const remoteReads: string[] = [];
        const runner: ScmCommandRunner = command => {
            if (command.args[0] === 'remote') remoteReads.push(command.cwd);
            return host(command);
        };
        const worktrees = await runWithScmCommandRunner(runner, () => readStorageWorktrees({ cwds: [f.root], registry: f.registry }));
        expect(f.find(worktrees, f.paths[1]!)?.pullRequestState).toBe('open');
        // The others have no hosted remote, so they have no pull request.
        expect(f.find(worktrees, f.paths[2]!)?.pullRequestState).toBeNull();
        expect(remoteReads.map(cwd => [f.root, f.paths[1]!].findIndex(path => canonicalAbsolutePathsEqual(path, cwd)))).toEqual([0, 1]);
    }, 120_000);

    it.each(['onbranch:b1', 'gitdir:**/w1'])('finds the linked worktree pull request with includeIf %s', async condition => {
        const f = await fixture();
        git(f.root, 'remote', 'set-url', 'origin', join(f.root, 'elsewhere.git'));
        const included = join(f.root, '.git', 'hosted-branch.config');
        git(f.root, 'config', '--file', included, 'remote.forge.url', 'https://github.com/example/fixture.git');
        git(f.root, 'config', '--file', included, 'remote.forge.fetch', '+refs/heads/*:refs/remotes/forge/*');
        git(f.root, 'config', '--file', included, 'branch.b1.remote', 'forge');
        git(f.root, 'config', '--file', included, 'branch.b1.merge', 'refs/heads/b1');
        git(f.root, 'config', `includeIf.${condition}.path`, included);
        git(f.root, 'update-ref', 'refs/remotes/forge/b1', 'main^');

        expect(git(f.paths[1]!, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('forge/b1');
        expect(await f.listPullRequests(f.paths[1]!)).toMatchObject({ success: true });

        const worktrees = await runWithScmCommandRunner(host, () => readStorageWorktrees({ cwds: [f.root], registry: f.registry }));
        expect(f.find(worktrees, f.paths[1]!)).toMatchObject({
            pullRequestState: 'open',
            facts: { upstream: 'forge/b1', ahead: 1 },
        });
        expect(f.find(worktrees, f.paths[2]!)?.pullRequestState).toBeNull();
    }, 120_000);

    it('does not repeat the repository for Sessions in its other worktrees', async () => {
        const f = await fixture();
        let snapshots = 0;
        const runner: ScmCommandRunner = command => {
            if (command.args[0] === 'status' && command.args.includes('--show-stash')) snapshots++;
            return host(command);
        };
        const worktrees = await runWithScmCommandRunner(runner, () => readStorageWorktrees({ cwds: [f.root, ...f.paths], registry: f.registry }));
        expect(worktrees.length).toBeGreaterThan(WORKTREES);
        // Only the reads already running beside the first one can overlap it.
        expect(snapshots).toBeLessThanOrEqual(4);
    }, 120_000);

    it('checks a branch again for the main checkout when its worktree check was cut short', async () => {
        const f = await fixture();
        const landed = git(f.root, 'rev-parse', 'b0');
        let interrupted = false;
        let interruptComparison = false;
        const runner: ScmCommandRunner = async command => {
            if (!interrupted && command.args[0] === 'cherry' && command.args.includes(landed)) {
                interrupted = true;
                interruptComparison = true;
                return { success: false, stdout: '', stderr: 'interrupted', exitCode: -1, timedOut: true };
            }
            // Keep the fallback comparison from proving the merge, so only the repeated cherry can.
            if (interruptComparison && command.args[0] === 'log') {
                interruptComparison = false;
                return { success: false, stdout: '', stderr: 'interrupted', exitCode: -1, timedOut: true };
            }
            return host(command);
        };
        const worktrees = await runWithScmCommandRunner(runner, () => readStorageWorktrees({ cwds: [f.root], registry: f.registry }));
        expect(interrupted).toBe(true);
        expect(f.find(worktrees, f.paths[0]!)?.facts?.mergeStatus).toBe('unmerged');
        expect(f.find(worktrees, f.root)?.facts?.retention?.losses?.unpushedBranches.find(branch => branch.name === 'b0'))
            .toEqual({ name: 'b0', ahead: 1, mergedByPatchId: true });
    }, 120_000);
});
