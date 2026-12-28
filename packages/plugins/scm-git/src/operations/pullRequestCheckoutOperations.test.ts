import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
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
    runWithGitScmCommandRunner,
    runWithRealGitScmRuntime,
    type GitScmCommandRunner,
} from '../testkit/scmRuntime.test-support.js';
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
    it.each([
        { isCrossRepository: false, upstream: 'origin/feature/scm-pr-7' },
        { isCrossRepository: true, upstream: null },
    ])('tracks the pull request branch only when it lives in this repository ($isCrossRepository)', async ({ isCrossRepository, upstream }) => {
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
            registry: createRegistry({ pullRequest: { ...pullRequest, isCrossRepository } }),
            readSnapshot: async () => createSnapshot(),
        });

        const response = await runWithRealGitScmRuntime(() => operations.checkout({
            context: { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } },
            request: { prReference: { number: 7 } },
        }));

        expect(response).toMatchObject({ success: true, branch: 'feature/scm-pr-7' });
        expect(git(workspace, ['for-each-ref', '--format=%(upstream:short)', 'refs/heads/feature/scm-pr-7']) || null).toBe(upstream);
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
