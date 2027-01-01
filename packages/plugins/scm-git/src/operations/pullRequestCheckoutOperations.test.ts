import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

import type {
  ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';
import type {
  ScmPullRequestSummary,
  ScmWorkingSnapshot,
} from '@happier-dev/plugin-sdk/scm';

import type { ScmBackendContext } from '../types.js';
import {
    createEmptyScmHostingProviderRegistry,
    createRealGitScmBackendRuntimeServices,
    runWithGitScmCommandRunner,
    runWithRealGitScmRuntime,
    type GitScmCommandRunner,
} from '../testkit/scmRuntime.test-support.js';
import { getGitSnapshot } from '../repository.js';
import { gitRemotePull, gitRemotePush } from './remoteOperations.js';
import { gitRemotePublish } from './publishOperations.js';
import { createGitPullRequestReadOperations } from './pullRequestReadOperations.js';
import { createGitPullRequestOpenOrReuseOperation } from './pullRequestOpenOrReuseOperation.js';
import { createGitPullRequestCheckoutOperations } from './pullRequestCheckoutOperations.js';
import { createGithubRestAdapter } from '../../../scm-github/src/pullRequests/restAdapter.js';
import { githubHostingProviderAdapter, GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../../scm-github/src/adapter.js';
import { GITHUB_PLUGIN_ID } from '../../../scm-github/src/observations/githubProviderContracts.js';
import { createScmHostingProviderRegistry } from '../../../../../apps/cli/src/scm/hostingProviders/registry';

const provider: ScmHostingProviderRef = {
    id: 'scm.github',
    kind: 'github',
    displayName: 'GitHub',
    baseUrl: 'https://github.com',
    remoteName: 'origin',
    urlSafety: { allowedSchemes: ['https:'] },
};

const pullRequest: ScmPullRequestSummary = {
    provider,
    number: 7,
    title: 'Checkout PR',
    url: 'https://github.com/happier-dev/happier/pull/7',
    baseBranch: 'main',
    headBranch: 'feature/scm-pr-7',
    headSha: 'abc1234',
    baseSha: 'def5678',
    state: 'open',
};

const context: ScmBackendContext = {
    cwd: '/repo',
    projectKey: 'machine:/repo',
    detection: { isRepo: true, rootPath: '/repo', mode: '.git' },
};

function createSnapshot(input?: Readonly<{
    provider?: ScmHostingProviderRef;
}>): ScmWorkingSnapshot {
    return {
        projectKey: context.projectKey,
        fetchedAt: 100,
        repo: {
            isRepo: true,
            rootPath: '/repo',
            backendId: 'git',
            mode: '.git',
            remotes: [{ name: 'origin', fetchUrl: 'https://github.com/happier-dev/happier.git' }],
            worktrees: [],
        },
        capabilities: { capabilityScope: 'local-backend' },
        branch: { head: 'main', upstream: 'origin/main', ahead: 0, behind: 0, detached: false },
        hostingProvider: input?.provider ?? provider,
        pullRequestStatus: null,
        hasConflicts: false,
        entries: [],
        totals: {
            includedFiles: 0,
            pendingFiles: 0,
            untrackedFiles: 0,
            includedAdded: 0,
            includedRemoved: 0,
            pendingAdded: 0,
            pendingRemoved: 0,
        },
    };
}

function createRegistry(input?: Readonly<{
    branch?: string;
    remoteRef?: string;
    pullRequest?: ScmPullRequestSummary;
}>) {
    return {
        getPullRequestCheckout(id: string) {
            return id === provider.id
                ? {
                    resolvePullRequestCheckoutReference: vi.fn(async () => ({
                        pullRequest: input?.pullRequest ?? pullRequest,
                        branch: input?.branch ?? 'feature/scm-pr-7',
                        remoteRef: input?.remoteRef ?? 'refs/pull/7/head',
                        headSha: 'abc1234',
                        baseSha: 'def5678',
                    })),
                }
                : undefined;
        },
    };
}

describe('git pull request checkout operations', () => {
    it('returns the forge throttle instant from checkout and worktree preparation before Git effects', async () => {
        const adapter = createGithubRestAdapter({
            resolveToken: async () => ({ kind: 'available', token: 'fixture-token' }),
            fetcher: async () => ({
                ok: false, status: 403, statusText: 'Forbidden',
                headers: new Headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' }),
                json: async () => ({ message: 'API rate limit exceeded.' }),
                text: async () => 'API rate limit exceeded.',
            }),
        });
        const registry = createScmHostingProviderRegistry({
            providers: [{ id: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID, pluginId: GITHUB_PLUGIN_ID,
                kind: 'github', displayName: 'GitHub', capabilities: [] }],
            runtimeRegistrations: [{ pluginId: GITHUB_PLUGIN_ID, occurrenceId: 'fixture', registration: {
                id: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID,
                adapter: { routing: githubHostingProviderAdapter, pullRequestCheckout: adapter },
            } }],
        });
        const runtimeServices = { resolveScmHostingProviderRegistry: async () => registry };
        const operations = createGitPullRequestCheckoutOperations({ registry, runtimeServices });
        const workspace = mkdtempSync(join(tmpdir(), 'happier-pr-checkout-throttle-'));
        const git = (args: string[]) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim();
        git(['init', '-b', 'main']);
        git(['remote', 'add', 'origin', 'https://github.com/happier-dev/happier.git']);
        const actualContext = { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } };
        const expected = { success: false, errorCode: 'REMOTE_RATE_LIMITED', retryNotBeforeMs: 1900000000000 };
        await runWithRealGitScmRuntime(async () => {
            expect(await operations.checkout({ context: actualContext, request: { prReference: { number: 7 } } })).toMatchObject(expected);
            expect(await operations.prepareWorktree({ context: actualContext,
                request: { sourcePath: workspace, prReference: { number: 7 }, mode: 'worktree' } })).toMatchObject(expected);
        }, { hostingProviderRuntimeServices: runtimeServices });
        expect(git(['remote', 'get-url', 'origin'])).toBe('https://github.com/happier-dev/happier.git');
        expect(git(['branch', '--list'])).toBe('');
    });
    it('tracks a same-repository branch', async () => {
        const remote = mkdtempSync(join(tmpdir(), 'happier-pr-checkout-remote-'));
        const workspace = mkdtempSync(join(tmpdir(), 'happier-pr-checkout-clone-'));
        const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        git(remote, ['init', '-b', 'main']);
        const commit = (message: string) => git(remote, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', message]);
        commit('main');
        git(workspace, ['clone', remote, '.']);
        // The pull request was opened after this clone last read its remote.
        git(remote, ['switch', '-c', 'feature/scm-pr-7']);
        commit('feature');
        git(remote, ['update-ref', 'refs/pull/7/head', 'HEAD']);
        const operations = createGitPullRequestCheckoutOperations({
            registry: createRegistry({ pullRequest: { ...pullRequest, isCrossRepository: false } }),
            readSnapshot: async () => createSnapshot(),
        });

        const response = await runWithRealGitScmRuntime(() => operations.checkout({
            context: { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } },
            request: { prReference: { number: 7 } },
        }));

        expect(response).toMatchObject({ success: true, branch: 'feature/scm-pr-7' });
        expect(git(workspace, ['for-each-ref', '--format=%(upstream:short)', 'refs/heads/feature/scm-pr-7'])).toBe('origin/feature/scm-pr-7');
        expect(git(workspace, ['rev-parse', 'HEAD'])).toBe(git(remote, ['rev-parse', 'HEAD']));
    });
    it.each([
        { entry: 'checkout', forkRemote: false },
        { entry: 'checkout', forkRemote: true },
        { entry: 'worktree', forkRemote: false },
    ] as const)('takes the pull request from the repository it was selected in when origin fetches from another one ($entry, own remote=$forkRemote)', async ({ entry, forkRemote }) => {
        const [upstream, fork, workspace] = ['upstream', 'fork', 'clone']
            .map((name) => mkdtempSync(join(tmpdir(), `happier-pr-two-addresses-${name}-`))) as [string, string, string];
        const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        const commit = (cwd: string, message: string) => git(cwd, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', message]);
        for (const repository of [upstream, fork]) {
            git(repository, ['init', '-b', 'main']);
            commit(repository, `pull request 7 of ${repository}`);
            git(repository, ['update-ref', 'refs/pull/7/head', 'HEAD']);
        }
        git(workspace, ['clone', upstream, '.']);
        git(workspace, ['remote', 'set-url', '--push', 'origin', fork]);
        if (forkRemote) git(workspace, ['remote', 'add', 'fork', fork]);
        const snapshot = createSnapshot();
        const operations = createGitPullRequestCheckoutOperations({
            registry: createRegistry({ pullRequest: { ...pullRequest, isCrossRepository: false } }),
            readSnapshot: async () => ({ ...snapshot, repo: { ...snapshot.repo, remotes: [
                { name: 'origin', fetchUrl: upstream, pushUrl: fork },
                ...(forkRemote ? [{ name: 'fork', fetchUrl: fork, pushUrl: fork }] : []),
            ] } }),
        });
        const actualContext = { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } };

        const response = await runWithRealGitScmRuntime(async () => entry === 'checkout'
            ? operations.checkout({ context: actualContext, request: { prReference: { number: 7 } } })
            : operations.prepareWorktree({ context: actualContext,
                request: { sourcePath: workspace, prReference: { number: 7 }, mode: 'worktree' } }));

        expect(response).toMatchObject({ success: true, branch: 'feature/scm-pr-7' });
        expect(git(workspace, ['rev-parse', 'feature/scm-pr-7'])).toBe(git(fork, ['rev-parse', 'HEAD']));
        // origin is the other repository, so its branches never become this branch's upstream.
        expect(git(workspace, ['for-each-ref', '--format=%(upstream:short)', 'refs/heads/feature/scm-pr-7']))
            .toBe(forkRemote ? 'fork/feature/scm-pr-7' : '');
    });
    it.each(['checkout', 'worktree', 'free', 'same-tip', 'reopen-alias', 'routing', 'stale-tip', 'tracking-failure', 'gitlab-compose', 'deleted-fork'] as const)(
        'checks out and keeps fork work on the fork (%s)', async (mode) => {
        const root = mkdtempSync(join(tmpdir(), 'happier-pr-fork-main-'));
        const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        try {
            git(root, ['init', '-b', 'main', 'base']);
            const upstream = join(root, 'base');
            const fork = join(root, 'fork');
            const checkout = join(root, 'checkout');
            const commit = (cwd: string, message: string) => git(cwd, [
                '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', message,
            ]);
            commit(upstream, 'base');
            git(root, ['clone', '--bare', upstream, fork]);
            git(root, ['clone', upstream, checkout]);
            const personalMain = git(checkout, ['rev-parse', 'main']);
            commit(upstream, 'fork work');
            const prTip = git(upstream, ['rev-parse', 'HEAD']);
            git(upstream, ['push', fork, 'HEAD:refs/heads/main']);
            git(upstream, ['update-ref', 'refs/pull/7/head', prTip]);
            const targetUrl = 'https://github.com/happier-dev/happier.git';
            git(checkout, ['remote', 'set-url', 'origin', targetUrl]);
            git(checkout, ['config', `url.${upstream}.insteadOf`, targetUrl]);
            git(checkout, ['config', `url.${fork}.insteadOf`, 'https://github.com/octocat/happier.git']);
            if (mode === 'free' || mode === 'deleted-fork') {
                git(checkout, ['switch', '-c', 'personal']);
                git(checkout, ['branch', '-D', 'main']);
            }
            if (mode === 'same-tip') {
                git(checkout, ['fetch', 'origin']);
                git(checkout, ['merge', '--ff-only', 'origin/main']);
            }
            if (mode === 'stale-tip') {
                commit(upstream, 'newer fork work');
                git(upstream, ['push', fork, 'HEAD:refs/heads/main']);
            }
            const actualContext = { ...context, cwd: checkout, detection: { ...context.detection, rootPath: checkout } };
            const repoProvider = { ...provider, nameWithOwner: 'happier-dev/happier' };
            const snapshot = createSnapshot({ provider: repoProvider });
            const operations = createGitPullRequestCheckoutOperations({
                registry: createRegistry({ branch: 'main', pullRequest: { ...pullRequest, provider: repoProvider,
                    headBranch: 'main', headSha: prTip, isCrossRepository: true, headRepositoryNameWithOwner: 'octocat/happier' } }),
                readSnapshot: async () => ({ ...snapshot, repo: { ...snapshot.repo, remotes: [{ name: 'origin', fetchUrl: upstream }] } }),
            });
            const deletedForkAdapter = mode === 'deleted-fork' ? createGithubRestAdapter({
                resolveToken: async () => ({ kind: 'available', token: 'fixture-token' }),
                fetcher: async () => new Response(JSON.stringify({
                    number: 7, title: 'Deleted fork', html_url: pullRequest.url, state: 'open',
                    base: { ref: 'main', sha: personalMain },
                    head: { ref: 'main', sha: prTip, repo: null },
                })),
            }) : null;
            const checkoutOperations = deletedForkAdapter ? createGitPullRequestCheckoutOperations({
                registry: { getPullRequestCheckout: () => deletedForkAdapter },
                readSnapshot: async () => snapshot,
            }) : operations;
            const checkoutPr = () => checkoutOperations.checkout({ context: actualContext, request: { prReference: { number: 7 } } });
            const open = () => runWithRealGitScmRuntime(() => mode === 'worktree'
                ? operations.prepareWorktree({ context: actualContext,
                    request: { sourcePath: checkout, prReference: { number: 7 }, mode: 'worktree' } })
                : checkoutPr());
            if (mode === 'tracking-failure') {
                const gitRuntime = createRealGitScmBackendRuntimeServices();
                const failed = await runWithGitScmCommandRunner(async (command) =>
                    command.args.some((arg) => arg.startsWith('--set-upstream-to='))
                        ? { success: false, stdout: '', stderr: 'cannot lock config file', exitCode: 1 }
                        : gitRuntime.runCommand(command), checkoutPr);
                expect(failed.success).toBe(false);
            }
            const response = await open();
            if (mode === 'deleted-fork') {
                expect(response, JSON.stringify(response)).toMatchObject({ success: true, branch: 'pr-7/main' });
                expect(git(checkout, ['rev-parse', 'HEAD'])).toBe(prTip);
                expect(git(checkout, ['branch', '--list', 'main'])).toBe('');
                expect(git(checkout, ['for-each-ref', '--format=%(upstream)', 'refs/heads/pr-7/main'])).toBe('');
                expect(await open()).toMatchObject({ success: true, branch: 'pr-7/main' });
                commit(checkout, 'unpublished work');
                const before = git(checkout, ['ls-remote', '--heads', 'origin']);
                await runWithRealGitScmRuntime(async () => {
                    expect(await gitRemotePush({ context: actualContext, request: { remote: 'origin', branch: 'main' } }))
                        .toMatchObject({ success: false, errorCode: 'REMOTE_UPSTREAM_REQUIRED' });
                    expect(await gitRemotePublish({ context: actualContext, request: {} }))
                        .toMatchObject({ success: false, errorCode: 'REMOTE_UPSTREAM_REQUIRED' });
                });
                expect(git(checkout, ['ls-remote', '--heads', 'origin'])).toBe(before);
                return;
            }
            expect(response, JSON.stringify(response)).toMatchObject({ success: true, branch: mode === 'free' ? 'main' : 'octocat/main' });
            const target = ('targetPath' in response && response.targetPath) || checkout;
            expect(git(target, ['rev-parse', 'HEAD'])).toBe(prTip);
            if (mode !== 'free') expect(git(checkout, ['rev-parse', 'main'])).toBe(mode === 'same-tip' ? prTip : personalMain);
            expect(git(target, ['rev-parse', '--symbolic-full-name', '@{upstream}'])).toBe('refs/remotes/octocat/main');
            if (mode === 'stale-tip') {
                expect(git(checkout, ['rev-parse', 'refs/remotes/octocat/main'])).toBe(git(fork, ['rev-parse', 'main']));
                return;
            }
            if (mode === 'same-tip' || mode === 'tracking-failure') return;
            if (mode === 'reopen-alias') git(checkout, ['branch', '-D', 'main']);
            if (mode === 'gitlab-compose') {
                const buildCompareUrl = vi.fn(() => ({ kind: 'resolved' as const, url: 'https://gitlab.example/target/project/-/merge_requests/new' }));
                const gitlab = { ...repoProvider, kind: 'gitlab' as const, id: 'scm.gitlab' };
                const reads = createGitPullRequestReadOperations({
                    registry: { ...createEmptyScmHostingProviderRegistry(), buildCompareUrl },
                    readSnapshot: async () => ({ ...createSnapshot({ provider: gitlab }),
                        branch: { ...snapshot.branch, head: 'octocat/main', upstream: 'octocat/main' } }),
                });
                await expect(runWithRealGitScmRuntime(() => reads.openCompose({ context: actualContext,
                    request: { base: 'dev', head: 'octocat/main' } }))).resolves.toMatchObject({
                    success: false, errorCode: 'FEATURE_UNSUPPORTED',
                });
                expect(buildCompareUrl).not.toHaveBeenCalled();
                git(checkout, ['switch', 'main']);
                const createPullRequest = vi.fn();
                const writes = createGitPullRequestOpenOrReuseOperation({
                    registry: { ...createEmptyScmHostingProviderRegistry(),
                        getPullRequests: () => ({ getPullRequest: vi.fn(), listPullRequests: vi.fn(), createPullRequest }),
                        buildCompareUrl },
                    readSnapshot: async () => ({ ...createSnapshot({ provider: gitlab }),
                        branch: { ...snapshot.branch, head: 'main', upstream: 'origin/main' } }),
                });
                await expect(runWithRealGitScmRuntime(() => writes.openOrReuse({ context: actualContext,
                    request: { base: 'dev', head: 'octocat/main' } }))).resolves.toMatchObject({
                    success: false, errorCode: 'FEATURE_UNSUPPORTED',
                });
                expect(createPullRequest).not.toHaveBeenCalled();
                return;
            }
            commit(target, 'local follow-up');
            expect(await open()).toMatchObject(response);
            const followUp = git(target, ['rev-parse', 'HEAD']);
            expect(followUp).not.toBe(prTip);

            const targetContext = { ...actualContext, cwd: target, detection: { ...actualContext.detection, rootPath: target } };
            if (mode === 'routing' || mode === 'free') {
                const targetBefore = git(upstream, ['rev-parse', 'main']);
                git(checkout, ['config', 'remote.origin.push', 'HEAD:refs/heads/main']);
                const refused = { success: false, errorCode: 'REMOTE_UPSTREAM_REQUIRED' };
                await runWithRealGitScmRuntime(async () => {
                    await expect(gitRemotePush({ context: targetContext, request: { remote: 'origin' } })).resolves.toMatchObject(refused);
                    await expect(gitRemotePush({ context: targetContext, request: {
                        remote: 'origin', branch: 'main', pushMode: 'force_with_lease', expectedRemoteOid: targetBefore,
                    } })).resolves.toMatchObject(refused);
                    await expect(gitRemotePull({ context: targetContext, request: { remote: 'origin', branch: 'main' } })).resolves.toMatchObject(refused);
                    git(checkout, ['remote', 'set-url', '--push', 'octocat', targetUrl]);
                    await expect(gitRemotePush({ context: targetContext, request: { remote: 'octocat' } })).resolves.toMatchObject(refused);
                    git(checkout, ['config', '--unset', 'remote.octocat.pushurl']);
                    await expect(gitRemotePublish({ context: targetContext, request: { remote: 'octocat' } })).resolves.toMatchObject({ success: true });
                    expect(git(fork, ['rev-parse', 'main'])).toBe(followUp);
                    const contributor = join(root, 'contributor');
                    git(root, ['clone', fork, contributor]);
                    commit(contributor, 'upstream follow-up');
                    git(contributor, ['push', 'origin', 'main']);
                    await expect(gitRemotePull({ context: targetContext, request: {} })).resolves.toMatchObject({ success: true });
                    expect(git(target, ['rev-parse', 'HEAD'])).toBe(git(contributor, ['rev-parse', 'HEAD']));
                    git(checkout, ['remote', 'remove', 'octocat']);
                    await expect(gitRemotePublish({ context: targetContext, request: { remote: 'origin' } })).resolves.toMatchObject(refused);
                    await expect(gitRemotePush({ context: targetContext, request: {} })).resolves.toMatchObject(refused);
                    await expect(gitRemotePull({ context: targetContext, request: {} })).resolves.toMatchObject(refused);
                });
                expect(git(upstream, ['rev-parse', 'main'])).toBe(targetBefore);
                return;
            }
            const status = await runWithRealGitScmRuntime(() => getGitSnapshot({ context: targetContext }));
            expect(status.snapshot?.pullRequestStatus?.headBranch, JSON.stringify(status.snapshot?.branch)).toBe('main');
            await expect(runWithRealGitScmRuntime(() => gitRemotePush({ context: targetContext,
                request: { remote: 'octocat', branch: 'main' } }))).resolves.toMatchObject({ success: true });
            expect(git(fork, ['rev-parse', 'main'])).toBe(followUp);
            expect(git(fork, ['branch', '--list', 'octocat/main'])).toBe('');
            if (mode !== 'reopen-alias') expect(git(checkout, ['rev-parse', 'main'])).toBe(personalMain);
        } finally {
            rmSync(root, { force: true, recursive: true });
        }
    });
    it('fetches adapter-owned checkout refs and switches to a matching local PR branch without force or stash', async () => {
        const runner = vi.fn<GitScmCommandRunner>()
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '', exitCode: 0 })
            .mockResolvedValueOnce({ success: false, stdout: '', stderr: 'not found', exitCode: 1 })
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '', exitCode: 0 })
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '', exitCode: 0 });
        const operations = createGitPullRequestCheckoutOperations({
            registry: createRegistry(),
            readSnapshot: async () => createSnapshot(),
        });

        const response = await runWithGitScmCommandRunner(runner, () => operations.checkout({
            context,
            request: { cwd: '/repo', prReference: { number: 7 } },
        }));

        expect(response).toMatchObject({
            success: true,
            pullRequest,
            branch: 'feature/scm-pr-7',
            headSha: 'abc1234',
            baseSha: 'def5678',
        });
        expect(runner).toHaveBeenNthCalledWith(1, expect.objectContaining({
            command: 'git',
            args: ['fetch', '--', 'origin', 'refs/pull/7/head'],
        }));
        expect(runner).toHaveBeenNthCalledWith(3, expect.objectContaining({
            args: ['branch', '--', 'feature/scm-pr-7', 'FETCH_HEAD'],
        }));
        expect(runner).toHaveBeenNthCalledWith(4, expect.objectContaining({
            args: ['switch', 'feature/scm-pr-7'],
        }));
        expect(runner.mock.calls.flatMap(([call]) => call.args.join(' '))).not.toContain('--force');
        expect(runner.mock.calls.flatMap(([call]) => call.args.join(' '))).not.toContain('stash');
    });

    it.each([
        { present: 'a similar branch open in its own worktree', similar: true },
        { present: 'no similar branch', similar: false },
    ])('prepares and reopens the exact pull request branch with $present', async ({ similar }) => {
        const remote = mkdtempSync(join(tmpdir(), 'happier-pr-exact-remote-'));
        const workspace = mkdtempSync(join(tmpdir(), 'happier-pr-exact-clone-'));
        const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        const branch = 'feature/my--branch';
        git(remote, ['init', '-b', 'main']);
        git(remote, ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'base']);
        git(remote, ['update-ref', 'refs/pull/7/head', 'HEAD']);
        git(workspace, ['clone', remote, '.']);
        const similarPath = join(workspace, '.dev', 'worktree', 'feature', 'my-branch');
        if (similar) git(workspace, ['worktree', 'add', '-b', 'feature/my-branch', similarPath]);
        const actualContext = { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } };
        const operations = createGitPullRequestCheckoutOperations({
            registry: createRegistry({ branch }), readSnapshot: async () => createSnapshot(),
        });
        const prepare = () => runWithRealGitScmRuntime(() => operations.prepareWorktree({ context: actualContext,
            request: { sourcePath: workspace, prReference: { number: 7 }, mode: 'worktree' } }));

        const first = await prepare();
        expect(first).toMatchObject({ success: true, branch });
        if (!first.success || !first.targetPath) throw new Error('expected a prepared worktree');
        expect(git(first.targetPath, ['symbolic-ref', '--short', 'HEAD'])).toBe(branch);
        expect(await prepare()).toMatchObject({ success: true, branch, targetPath: first.targetPath });
        if (similar) expect(git(similarPath, ['symbolic-ref', '--short', 'HEAD'])).toBe('feature/my-branch');
    });

    it('fetches the provider PR ref before delegating worktree realization through the existing checkout seam', async () => {
        const runner = vi.fn<GitScmCommandRunner>()
            // Where new worktrees go: beside each other in the main checkout.
            .mockResolvedValueOnce({ success: true, stdout: 'worktree /repo\0HEAD abc1234\0branch refs/heads/main\0\0', stderr: '', exitCode: 0 })
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '', exitCode: 0 })
            .mockResolvedValueOnce({ success: false, stdout: '', stderr: 'not found', exitCode: 1 })
            .mockResolvedValueOnce({ success: true, stdout: '', stderr: '', exitCode: 0 });
        const realizeWorkspaceCheckout = vi.fn(async () => ({
            kind: 'git_worktree' as const,
            targetPath: '/repo/.dev/worktree/feature/scm-pr-7',
        }));
        const operations = createGitPullRequestCheckoutOperations({
            registry: createRegistry(),
            readSnapshot: async () => createSnapshot(),
            realizeWorkspaceCheckout,
        });

        const response = await runWithGitScmCommandRunner(runner, () => operations.prepareWorktree({
            context,
            request: {
                cwd: '/repo',
                sourcePath: '/repo',
                prReference: { number: 7 },
                mode: 'worktree',
            },
        }));

        expect(response).toMatchObject({
            success: true,
            targetPath: '/repo/.dev/worktree/feature/scm-pr-7',
            branch: 'feature/scm-pr-7',
            pullRequest,
        });
        expect(runner).toHaveBeenNthCalledWith(2, expect.objectContaining({
            command: 'git',
            args: ['fetch', '--', 'origin', 'refs/pull/7/head'],
        }));
        expect(runner).toHaveBeenNthCalledWith(4, expect.objectContaining({
            args: ['branch', '--', 'feature/scm-pr-7', 'FETCH_HEAD'],
        }));
        expect(realizeWorkspaceCheckout).toHaveBeenCalledWith({
            context,
            workspaceCheckoutRealization: {
                kind: 'git_worktree',
                sourcePath: '/repo',
                displayName: 'feature/scm-pr-7',
                baseRef: 'feature/scm-pr-7',
                branchMode: 'existing',
                targetPath: '/repo/.dev/worktree/feature/scm-pr-7',
            },
        });
    });

    it('rejects unsafe provider checkout refs before invoking git fetch', async () => {
        const runner = vi.fn<GitScmCommandRunner>()
            .mockResolvedValue({ success: true, stdout: '', stderr: '', exitCode: 0 });
        const operations = createGitPullRequestCheckoutOperations({
            registry: createRegistry({ remoteRef: '--upload-pack=/tmp/evil' }),
            readSnapshot: async () => createSnapshot(),
        });

        const response = await runWithGitScmCommandRunner(runner, () => operations.checkout({
            context,
            request: { cwd: '/repo', prReference: { number: 7 } },
        }));

        expect(response).toMatchObject({
            success: false,
        });
        expect(runner).not.toHaveBeenCalled();
    });

    it('rejects unsupported provider branch ref syntax before invoking git fetch', async () => {
        const runner = vi.fn<GitScmCommandRunner>()
            .mockResolvedValue({ success: true, stdout: '', stderr: '', exitCode: 0 });
        const operations = createGitPullRequestCheckoutOperations({
            registry: createRegistry({ branch: 'feature..evil' }),
            readSnapshot: async () => createSnapshot(),
        });

        const response = await runWithGitScmCommandRunner(runner, () => operations.checkout({
            context,
            request: { cwd: '/repo', prReference: { number: 7 } },
        }));

        expect(response).toMatchObject({
            success: false,
        });
        expect(runner).not.toHaveBeenCalled();
    });

    it.each([
        '--upload-pack=/tmp/evil',
        '../evil',
        '.',
    ])('rejects unsafe remote name %s before invoking git fetch', async (remoteName) => {
        const runner = vi.fn<GitScmCommandRunner>()
            .mockResolvedValue({ success: true, stdout: '', stderr: '', exitCode: 0 });
        const operations = createGitPullRequestCheckoutOperations({
            registry: createRegistry(),
            readSnapshot: async () => createSnapshot({
                provider: {
                    ...provider,
                    remoteName,
                },
            }),
        });

        const response = await runWithGitScmCommandRunner(runner, () => operations.checkout({
            context,
            request: { cwd: '/repo', prReference: { number: 7 } },
        }));

        expect(response).toMatchObject({
            success: false,
        });
        expect(runner).not.toHaveBeenCalled();
    });
});
