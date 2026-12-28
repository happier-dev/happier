import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRealGitScmBackendRuntimeServices, runWithGitScmCommandRunner, runWithRealGitScmRuntime } from '../testkit/scmRuntime.test-support.js';

import type {
  ScmBranchCreateResponse,
  ScmCommitCreateResponse,
  ScmPullRequestOpenOrReuseResponse,
  ScmRemotePublishResponse,
  ScmRemoteResponse,
  ScmWorkingSnapshot,
} from '@happier-dev/plugin-sdk/scm';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';

import type { ScmBackendContext } from '../types.js';
import { createGitBackend } from '../backend.js';
import { createGitRunStackedPullRequestAction } from './runStackedPullRequestAction.js';
import { createGithubRestAdapter } from '../../../scm-github/src/pullRequests/restAdapter.js';
import { githubHostingProviderAdapter, GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../../scm-github/src/adapter.js';
import { GITHUB_PLUGIN_ID } from '../../../scm-github/src/observations/githubProviderContracts.js';
import { createScmHostingProviderRegistry } from '../../../../../apps/cli/src/scm/hostingProviders/registry';

const context: ScmBackendContext = {
    cwd: '/repo',
    projectKey: 'machine:/repo',
    detection: { isRepo: true, rootPath: '/repo', mode: '.git' },
};

function createSnapshot(input?: Partial<ScmWorkingSnapshot['branch']>): ScmWorkingSnapshot {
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
        branch: {
            head: 'feature/scm-pr-7',
            upstream: 'origin/main',
            ahead: 1,
            behind: 0,
            detached: false,
            ...input,
        },
        hostingProvider: null,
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

describe('run stacked pull request action', () => {
    it.each(['pushAndOpenOrReuse', 'commitPushAndOpenOrReuse', 'commit', 'push'] as const)(
        'handles an omitted base for %s before changing refs',
        async (action) => {
            const cwd = mkdtempSync(join(tmpdir(), 'happier-stacked-base-'));
            const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
            try {
                git('init', '-q', '-b', 'topic');
                git('config', 'user.name', 'Test');
                git('config', 'user.email', 'test@example.com');
                git('commit', '--allow-empty', '-qm', 'base');
                git('init', '-q', '--bare', 'remote.git');
                git('remote', 'add', 'origin', './remote.git');
                git('push', '-q', '-u', 'origin', 'topic');
                const remoteTip = git('rev-parse', 'HEAD');
                git('commit', '--allow-empty', '-qm', 'local change');
                const localTip = git('rev-parse', 'HEAD');
                writeFileSync(join(cwd, 'selected.txt'), 'staged edit');
                git('add', 'selected.txt');

                const backend = createGitBackend();
                const result = await runWithRealGitScmRuntime(() => backend.pullRequestRunStacked!({
                    context: { ...context, cwd, detection: { ...context.detection, rootPath: cwd } },
                    request: { action, commitMessage: 'Commit selected edit' },
                }));
                const pushedTip = git('--git-dir=remote.git', 'rev-parse', 'refs/heads/topic');

                if (action === 'commit') {
                    expect(result.success).toBe(true);
                    expect(git('show', 'HEAD:selected.txt')).toBe('staged edit');
                    expect(pushedTip).toBe(remoteTip);
                } else if (action === 'push') {
                    expect(result.success).toBe(true);
                    expect(pushedTip).toBe(localTip);
                    expect(git('diff', '--cached', '--name-only')).toBe('selected.txt');
                } else {
                    expect(git('rev-parse', 'HEAD')).toBe(localTip);
                    expect(pushedTip).toBe(remoteTip);
                    expect(git('diff', '--cached', '--name-only')).toBe('selected.txt');
                    expect(result).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST });
                    expect(result.events.map(event => event.kind)).toEqual(['action_started', 'action_failed']);
                }
            } finally {
                rmSync(cwd, { force: true, recursive: true });
            }
        },
    );

    it.each([
        { checkout: 'main', action: 'commitPushAndOpenOrReuse', base: 'main', head: 'feature', featureBranch: undefined, allowed: false },
        { checkout: 'main', action: 'commitAndPush', base: undefined, head: 'feature', featureBranch: undefined, allowed: false },
        { checkout: 'feature', action: 'commitPushAndOpenOrReuse', base: 'main', head: 'feature', featureBranch: undefined, allowed: true },
        { checkout: 'review/feature', action: 'commitAndPush', base: undefined, head: 'feature', featureBranch: undefined, allowed: true },
        { checkout: 'main', action: 'commitAndPush', base: 'main', head: 'generated', featureBranch: 'generated', allowed: true },
    ] as const)('uses the requested commit destination for $action from $checkout to $head', async ({
        checkout, action, base, head, featureBranch, allowed,
    }) => {
        const root = mkdtempSync(join(tmpdir(), 'happier-stacked-branch-'));
        const cwd = join(root, 'checkout');
        const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        try {
            mkdirSync(cwd);
            git('init', '-q', '-b', 'main');
            git('init', '--bare', '-q', '../origin.git');
            git('config', 'protocol.allow', 'never');
            git('config', 'protocol.file.allow', 'always');
            git('config', 'user.name', 'PR test');
            git('config', 'user.email', 'pr@example.com');
            git('commit', '--allow-empty', '-qm', 'base');
            const main = git('rev-parse', 'main');
            git('remote', 'add', 'origin', '../origin.git');
            git('push', '-q', '-u', 'origin', 'main');
            git('checkout', '-qb', 'feature');
            git('commit', '--allow-empty', '-qm', 'existing feature change');
            const feature = git('rev-parse', 'feature');
            git('push', '-q', '-u', 'origin', 'feature');
            git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
            if (checkout === 'review/feature') git('checkout', '-qb', checkout, '--track', 'origin/feature');
            else git('checkout', '-q', checkout);
            writeFileSync(join(cwd, 'selected.txt'), 'staged edit\n');
            git('add', 'selected.txt');

            const opensPullRequest = action === 'commitPushAndOpenOrReuse';
            const forgeUrl = 'https://github.com/team/project';
            const adapter = createGithubRestAdapter({
                resolveToken: async () => ({ kind: 'available', token: 'fixture-token' }),
                fetcher: async (_url, init) => {
                    if (init?.method !== 'POST') return Response.json([]);
                    const { base, head, title } = JSON.parse(String(init.body));
                    return Response.json({
                        title,
                        number: 42,
                        state: 'open',
                        html_url: 'https://github.com/team/project/pull/42',
                        base: { ref: base },
                        head: {
                            ref: head,
                            sha: git('--git-dir=../origin.git', 'rev-parse', `refs/heads/${head}`),
                            repo: { full_name: 'team/project' },
                        },
                    }, { status: 201 });
                },
            });
            const registry = createScmHostingProviderRegistry({
                providers: [{ id: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID, pluginId: GITHUB_PLUGIN_ID,
                    kind: 'github', displayName: 'GitHub', capabilities: [] }],
                runtimeRegistrations: [{ pluginId: GITHUB_PLUGIN_ID, occurrenceId: 'fixture', registration: {
                    id: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID,
                    adapter: {
                        routing: {
                            ...githubHostingProviderAdapter,
                            detectRemote: input => githubHostingProviderAdapter.detectRemote({ ...input, remoteUrl: forgeUrl }),
                        },
                        pullRequests: adapter,
                    },
                } }],
            });
            const backend = createGitBackend();
            const result = await runWithRealGitScmRuntime(() => backend.pullRequestRunStacked!({
                context: { ...context, cwd, detection: { ...context.detection, rootPath: cwd } },
                request: {
                    action,
                    head,
                    ...(base ? { base } : {}),
                    ...(featureBranch ? { featureBranch, defaultBranchPushPolicy: 'requires-feature-branch' } : {}),
                    commitMessage: 'Commit selected edit',
                    ...(opensPullRequest ? { body: '' } : {}),
                },
            }), { hostingProviderRuntimeServices: { resolveScmHostingProviderRegistry: async () => registry } });

            expect(git('rev-parse', 'main')).toBe(main);
            expect(git('--git-dir=../origin.git', 'rev-parse', 'main')).toBe(main);
            if (!allowed) {
                expect(git('rev-parse', 'feature')).toBe(feature);
                expect(git('--git-dir=../origin.git', 'rev-parse', 'feature')).toBe(feature);
                expect(git('symbolic-ref', '--short', 'HEAD')).toBe('main');
                expect(git('diff', '--cached', '--name-only')).toBe('selected.txt');
                expect(result).toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST });
                expect(result.events.map(event => event.kind)).toEqual(['action_started', 'action_failed']);
                return;
            }

            const landed = git('rev-parse', 'HEAD');
            expect(git('symbolic-ref', '--short', 'HEAD')).toBe(featureBranch ?? checkout);
            expect(git('show', 'HEAD:selected.txt')).toBe('staged edit');
            expect(git('--git-dir=../origin.git', 'rev-parse', head)).toBe(landed);
            expect(result.success, result.success ? undefined : result.error).toBe(true);
            expect(result).toMatchObject({ branch: head, commitSha: landed });
            if (opensPullRequest) {
                expect(result.pullRequest).toMatchObject({ baseBranch: base, headBranch: head, headSha: landed });
            }
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
    it.each([false, true])('retains canonical retry metadata from the real PR owner in a stacked action after commit=$0', async (commitFirst) => {
        const adapter = createGithubRestAdapter({
            resolveToken: async () => ({ kind: 'available', token: 'fixture-token' }),
            fetcher: async (_url, init) => {
                const throttled = init?.method === 'POST';
                return {
                    ok: !throttled, status: throttled ? 403 : 200, statusText: throttled ? 'Forbidden' : 'OK',
                    headers: new Headers(throttled ? { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' } : {}),
                    json: async () => throttled ? { message: 'API rate limit exceeded.' } : [],
                    text: async () => JSON.stringify(throttled ? { message: 'API rate limit exceeded.' } : []),
                };
            },
        });
        const registry = createScmHostingProviderRegistry({
            providers: [{ id: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID, pluginId: GITHUB_PLUGIN_ID,
                kind: 'github', displayName: 'GitHub', capabilities: [] }],
            runtimeRegistrations: [{ pluginId: GITHUB_PLUGIN_ID, occurrenceId: 'fixture', registration: {
                id: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID,
                adapter: { routing: githubHostingProviderAdapter, pullRequests: adapter },
            } }],
        });
        const workspace = mkdtempSync(join(tmpdir(), 'happier-stacked-throttle-'));
        const git = (args: string[]) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim();
        try {
            git(['init', '-b', 'main']);
            git(['-c', 'user.name=Happier Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'base']);
            git(['checkout', '-b', 'feature/stacked-throttle']);
            git(['remote', 'add', 'origin', 'https://github.com/happier-dev/happier.git']);
            git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);
            git(['update-ref', 'refs/remotes/origin/feature/stacked-throttle', 'HEAD']);
            git(['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
            git(['branch', '--set-upstream-to=origin/feature/stacked-throttle']);
            if (commitFirst) {
                git(['config', 'user.name', 'Happier Test']);
                git(['config', 'user.email', 'test@example.com']);
                writeFileSync(join(workspace, 'selected.txt'), 'selected\n');
            }
            const originalHead = git(['rev-parse', 'HEAD']);
            const runtime = createRealGitScmBackendRuntimeServices();
            const response = await runWithRealGitScmRuntime(() => runWithGitScmCommandRunner(async (input) => {
                // The Git network/process boundary is substituted; commit and PR logic stay real.
                if (input.args[0] === 'push') return { success: true, stdout: '', stderr: '', exitCode: 0 };
                return await runtime.runCommand(input);
            }, () => createGitRunStackedPullRequestAction().runStacked({
                context: { ...context, cwd: workspace, detection: { ...context.detection, rootPath: workspace } },
                request: { action: commitFirst ? 'commitPushAndOpenOrReuse' : 'openOrReuse', base: 'main', body: '',
                    ...(commitFirst ? { commitMessage: 'selected', filePaths: ['selected.txt'] } : {}) },
            })), { hostingProviderRuntimeServices: { resolveScmHostingProviderRegistry: async () => registry } });
            const finalHead = git(['rev-parse', 'HEAD']);
            expect(response).toMatchObject({
                success: false, errorCode: 'REMOTE_RATE_LIMITED', retryNotBeforeMs: 1900000000000,
                outcome: commitFirst
                    ? { kind: 'effect_applied_with_warning', errorCode: 'REMOTE_RATE_LIMITED', effect: { kind: 'commit', commitSha: finalHead } }
                    : { kind: 'failed', errorCode: 'REMOTE_RATE_LIMITED' },
                events: expect.arrayContaining([expect.objectContaining({ kind: 'action_failed', phase: 'pr' })]),
            });
            if (commitFirst) {
                expect(finalHead).not.toBe(originalHead);
                expect(response).toMatchObject({ commitSha: finalHead, commitPublication: { state: 'published' } });
                expect(git(['show', 'HEAD:selected.txt'])).toBe('selected');
            } else expect(finalHead).toBe(originalHead);
        } finally { rmSync(workspace, { recursive: true, force: true }); }
    });
    it('preserves a landed commit after post-publication process failure and stops before push', async () => {
        const cwd = mkdtempSync(join(tmpdir(), 'happier-stacked-publication-'));
        const git = (args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        try {
            git(['init', '-q']);
            git(['config', 'user.name', 'Happier Test']);
            git(['config', 'user.email', 'test@example.com']);
            writeFileSync(join(cwd, 'a.txt'), 'base\n');
            git(['add', 'a.txt']); git(['commit', '-qm', 'base']);
            mkdirSync(join(cwd, '.git', 'hooks'), { recursive: true });
            writeFileSync(join(cwd, '.git', 'hooks', 'post-commit'), '#!/bin/sh\nexit 0\n');
            chmodSync(join(cwd, '.git', 'hooks', 'post-commit'), 0o755);
            writeFileSync(join(cwd, 'a.txt'), 'selected\n');
            const runtime = createRealGitScmBackendRuntimeServices();
            let postPublicationFailure = false;
            let pushed = false;
            const response = await runWithGitScmCommandRunner(async (input) => {
                if (input.args[0] === 'push') pushed = true;
                const result = await runtime.runCommand(input);
                // The process boundary loses its terminal observation after the real effect.
                if (input.args[0] === 'commit' || (input.args[0] === 'hook' && input.args.includes('post-commit'))) {
                    postPublicationFailure = true;
                    return { ...result, success: false, timedOut: true, exitCode: -1, stderr: 'post-commit observer timed out' };
                }
                return result;
            }, () => createGitRunStackedPullRequestAction().runStacked({ context: { cwd, projectKey: 'test', detection: { isRepo: true, rootPath: cwd, mode: '.git' } }, request: { action: 'commitAndPush', commitMessage: 'selected', filePaths: ['a.txt'] } }));
            expect({ postPublicationFailure, response }).toMatchObject({ postPublicationFailure: true });
            const landed = git(['rev-parse', 'HEAD']);
            expect(git(['show', 'HEAD:a.txt'])).toBe('selected');
            expect(response).toMatchObject({ success: false, commitSha: landed, outcome: { kind: 'effect_applied_with_warning', effect: { kind: 'commit', commitSha: landed } } });
            expect(pushed).toBe(false);
        } finally { rmSync(cwd, { recursive: true, force: true }); }
    });
    it('records ordered progress and returns the validated nextAction from open-or-reuse on success', async () => {
        const commit = vi.fn(async (): Promise<ScmCommitCreateResponse> => ({ success: true, commitSha: 'abc123' }));
        const push = vi.fn(async (): Promise<ScmRemoteResponse> => ({ success: true, stdout: '', stderr: '' }));
        const openOrReuse = vi.fn(async (): Promise<ScmPullRequestOpenOrReuseResponse> => ({
            success: true,
            pullRequest: null,
            composeUrl: 'https://github.com/happier-dev/happier/compare/main...feature',
            nextAction: {
                kind: 'openUrl',
                purpose: 'compose',
                url: 'https://github.com/happier-dev/happier/compare/main...feature',
                allowedBaseUrl: 'https://github.com',
                urlSafety: { allowedSchemes: ['https:'] },
            },
        }));
        const action = createGitRunStackedPullRequestAction({
            commitCreate: commit,
            remotePush: push,
            pullRequestOpenOrReuse: openOrReuse,
            readSnapshot: async () => createSnapshot({ head: 'feature', upstream: 'origin/feature' }),
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'commitPushAndOpenOrReuse',
                commitMessage: 'Commit stacked changes',
                base: 'main',
                head: 'feature',
            },
        });

        expect(response).toMatchObject({
            success: true,
            commitSha: 'abc123',
            nextAction: {
                kind: 'openUrl',
                purpose: 'compose',
                allowedBaseUrl: 'https://github.com',
            },
        });
        expect(response.events.map((event) => `${event.kind}:${event.phase ?? 'action'}`)).toEqual([
            'action_started:action',
            'phase_started:commit',
            'phase_finished:commit',
            'phase_started:push',
            'phase_finished:push',
            'phase_started:pr',
            'phase_finished:pr',
            'action_finished:action',
        ]);
    });

    it('appends a durable failure event before returning a failed phase response', async () => {
        const action = createGitRunStackedPullRequestAction({
            commitCreate: async () => ({
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.COMMIT_REQUIRED,
                error: 'Nothing to commit',
            }),
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'commit',
                commitMessage: 'Commit stacked changes',
            },
        });

        expect(response).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.COMMIT_REQUIRED,
        });
        expect(response.events.at(-1)).toMatchObject({
            kind: 'action_failed',
            phase: 'commit',
            timestamp: 1234,
        });
    });

    it.each([undefined, 'review/release'])('refuses a pull request from a review folder into the branch it follows before anything is pushed (head %s)', async (head) => {
        const pushed = vi.fn(async () => ({ success: true, stdout: '', stderr: '' }));
        const action = createGitRunStackedPullRequestAction({
            readSnapshot: async () => createSnapshot({ head: 'review/release', upstream: 'origin/release' }),
            publishActiveBranch: pushed, remotePush: pushed,
        });
        await expect(action.runStacked({ context, request: { action: 'pushAndOpenOrReuse', base: 'release', ...(head ? { head } : {}) } }))
            .resolves.toMatchObject({ success: false, errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST });
        expect(pushed).not.toHaveBeenCalled();
    });

    it('uses active-branch publish safety instead of raw push when upstream points at the base branch', async () => {
        const push = vi.fn(async (): Promise<ScmRemoteResponse> => ({ success: true, stdout: '', stderr: '' }));
        const publishActiveBranch = vi.fn(async () => ({ success: true }));
        const openOrReuse = vi.fn(async (): Promise<ScmPullRequestOpenOrReuseResponse> => ({
            success: true,
            pullRequest: null,
            nextAction: { kind: 'none' },
        }));
        const action = createGitRunStackedPullRequestAction({
            remotePush: push,
            pullRequestOpenOrReuse: openOrReuse,
            readSnapshot: async () => createSnapshot(),
            publishActiveBranch,
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'pushAndOpenOrReuse',
                base: 'main',
                title: 'Publish active branch safely',
            },
        });

        expect(response.success).toBe(true);
        expect(push).not.toHaveBeenCalled();
        expect(publishActiveBranch).toHaveBeenCalledWith({
            context,
            request: { cwd: '/repo' },
            headBranch: 'feature/scm-pr-7',
            reason: 'upstream_points_at_base',
        });
    });

    it('blocks explicit default-branch heads before the push phase', async () => {
        const push = vi.fn(async (): Promise<ScmRemoteResponse> => ({ success: true, stdout: '', stderr: '' }));
        const publishActiveBranch = vi.fn(async () => ({ success: true }));
        const openOrReuse = vi.fn(async (): Promise<ScmPullRequestOpenOrReuseResponse> => ({
            success: true,
            pullRequest: null,
            nextAction: { kind: 'none' },
        }));
        const action = createGitRunStackedPullRequestAction({
            remotePush: push,
            pullRequestOpenOrReuse: openOrReuse,
            readSnapshot: async () => ({
                ...createSnapshot({ head: 'main', upstream: null, ahead: 1 }),
                capabilities: {
                    capabilityScope: 'local-backend',
                    defaultBranchPushPolicy: 'requires-feature-branch',
                },
            }),
            publishActiveBranch,
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'pushAndOpenOrReuse',
                base: 'main',
                head: 'main',
                title: 'Do not push main',
                defaultBranchPushPolicy: 'requires-feature-branch',
            },
        });

        expect(response).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(push).not.toHaveBeenCalled();
        expect(publishActiveBranch).not.toHaveBeenCalled();
        expect(openOrReuse).not.toHaveBeenCalled();
        expect(response.events.at(-1)).toMatchObject({
            kind: 'action_failed',
        });
    });

    it('blocks implicit default-branch heads before committing', async () => {
        const commit = vi.fn(async (): Promise<ScmCommitCreateResponse> => ({ success: true, commitSha: 'abc123' }));
        const action = createGitRunStackedPullRequestAction({
            commitCreate: commit,
            readSnapshot: async () => ({
                ...createSnapshot({ head: 'main', upstream: 'origin/main', ahead: 1 }),
                capabilities: {
                    capabilityScope: 'local-backend',
                    defaultBranchPushPolicy: 'requires-feature-branch',
                },
            }),
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'commitPushAndOpenOrReuse',
                base: 'main',
                commitMessage: 'Should not commit on default branch',
                title: 'Should not open from default branch',
            },
        });

        expect(response).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(commit).not.toHaveBeenCalled();
    });

    it('uses the requested feature branch as the push and pull-request head', async () => {
        const push = vi.fn(async (): Promise<ScmRemoteResponse> => ({ success: true, stdout: '', stderr: '' }));
        const openOrReuse = vi.fn(async (): Promise<ScmPullRequestOpenOrReuseResponse> => ({
            success: true,
            pullRequest: null,
            nextAction: { kind: 'none' },
        }));
        const action = createGitRunStackedPullRequestAction({
            remotePush: push,
            pullRequestOpenOrReuse: openOrReuse,
            readSnapshot: async () => createSnapshot({
                head: 'feature/generated',
                upstream: 'origin/feature/generated',
                ahead: 1,
            }),
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'pushAndOpenOrReuse',
                base: 'main',
                featureBranch: 'feature/generated',
                title: 'Open generated feature branch',
            },
        });

        expect(response).toMatchObject({
            success: true,
            branch: 'feature/generated',
        });
        expect(push).toHaveBeenCalledWith({
            context,
            request: { cwd: '/repo', branch: 'feature/generated' },
        });
        expect(openOrReuse).toHaveBeenCalledWith({
            context,
            request: {
                cwd: '/repo',
                base: 'main',
                head: 'feature/generated',
                title: 'Open generated feature branch',
            },
        });
    });

    it('blocks requested feature branches that are not the active worktree branch before committing', async () => {
        const commit = vi.fn(async (): Promise<ScmCommitCreateResponse> => ({ success: true, commitSha: 'abc123' }));
        const push = vi.fn(async (): Promise<ScmRemoteResponse> => ({ success: true, stdout: '', stderr: '' }));
        const openOrReuse = vi.fn(async (): Promise<ScmPullRequestOpenOrReuseResponse> => ({
            success: true,
            pullRequest: null,
            nextAction: { kind: 'none' },
        }));
        const action = createGitRunStackedPullRequestAction({
            commitCreate: commit,
            remotePush: push,
            pullRequestOpenOrReuse: openOrReuse,
            readSnapshot: async () => createSnapshot({ head: 'main', upstream: 'origin/main', ahead: 1 }),
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'commitPushAndOpenOrReuse',
                base: 'main',
                featureBranch: 'feature/generated',
                commitMessage: 'Should not commit on main',
                title: 'Open generated feature branch',
            },
        });

        expect(response).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(commit).not.toHaveBeenCalled();
        expect(push).not.toHaveBeenCalled();
        expect(openOrReuse).not.toHaveBeenCalled();
    });

    it('creates and publishes a requested feature branch before committing from a default branch that requires feature branches', async () => {
        const calls: string[] = [];
        const branchCreate = vi.fn(async (): Promise<ScmBranchCreateResponse> => {
            calls.push('branch');
            return { success: true, stdout: '', stderr: '' };
        });
        const commit = vi.fn(async (): Promise<ScmCommitCreateResponse> => {
            calls.push('commit');
            return { success: true, commitSha: 'abc123' };
        });
        const publish = vi.fn(async (): Promise<ScmRemotePublishResponse> => {
            calls.push('publish');
            return { success: true, stdout: '', stderr: '' };
        });
        const push = vi.fn(async (): Promise<ScmRemoteResponse> => {
            calls.push('push');
            return { success: true, stdout: '', stderr: '' };
        });
        const openOrReuse = vi.fn(async (): Promise<ScmPullRequestOpenOrReuseResponse> => {
            calls.push('pr');
            return {
                success: true,
                pullRequest: null,
                nextAction: { kind: 'none' },
            };
        });
        const action = createGitRunStackedPullRequestAction({
            branchCreate,
            commitCreate: commit,
            remotePush: push,
            publishActiveBranch: publish,
            pullRequestOpenOrReuse: openOrReuse,
            readSnapshot: async () => ({
                ...createSnapshot({ head: 'main', upstream: 'origin/main', ahead: 1 }),
                capabilities: {
                    capabilityScope: 'local-backend',
                    defaultBranchPushPolicy: 'requires-feature-branch',
                },
            }),
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'commitPushAndOpenOrReuse',
                base: 'main',
                featureBranch: 'feature/generated',
                commitMessage: 'Commit on generated feature branch',
                title: 'Open generated feature branch',
            },
        });

        expect(response).toMatchObject({
            success: true,
            branch: 'feature/generated',
            commitSha: 'abc123',
        });
        expect(calls).toEqual(['branch', 'commit', 'publish', 'pr']);
        expect(branchCreate).toHaveBeenCalledWith({
            context,
            request: {
                cwd: '/repo',
                name: 'feature/generated',
                checkout: true,
                startPoint: 'main',
            },
        });
        expect(push).not.toHaveBeenCalled();
        expect(publish).toHaveBeenCalledWith({
            context,
            request: { cwd: '/repo' },
            headBranch: 'feature/generated',
            reason: 'missing_upstream',
        });
        expect(openOrReuse).toHaveBeenCalledWith({
            context,
            request: {
                cwd: '/repo',
                base: 'main',
                head: 'feature/generated',
                title: 'Open generated feature branch',
            },
        });
        expect(response.events.map((event) => `${event.kind}:${event.phase ?? 'action'}`)).toEqual([
            'action_started:action',
            'phase_started:branch',
            'phase_finished:branch',
            'phase_started:commit',
            'phase_finished:commit',
            'phase_started:push',
            'phase_finished:push',
            'phase_started:pr',
            'phase_finished:pr',
            'action_finished:action',
        ]);
    });

    it('blocks requested feature-branch commits when the active branch cannot be verified', async () => {
        const commit = vi.fn(async (): Promise<ScmCommitCreateResponse> => ({ success: true, commitSha: 'abc123' }));
        const action = createGitRunStackedPullRequestAction({
            commitCreate: commit,
            readSnapshot: async () => null,
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'commitPushAndOpenOrReuse',
                base: 'main',
                featureBranch: 'feature/generated',
                commitMessage: 'Should not commit without branch verification',
                title: 'Open generated feature branch',
            },
        });

        expect(response).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(commit).not.toHaveBeenCalled();
    });

    it('rejects conflicting requested head and feature branches before mutating', async () => {
        const commit = vi.fn(async (): Promise<ScmCommitCreateResponse> => ({ success: true, commitSha: 'abc123' }));
        const push = vi.fn(async (): Promise<ScmRemoteResponse> => ({ success: true, stdout: '', stderr: '' }));
        const openOrReuse = vi.fn(async (): Promise<ScmPullRequestOpenOrReuseResponse> => ({
            success: true,
            pullRequest: null,
            nextAction: { kind: 'none' },
        }));
        const action = createGitRunStackedPullRequestAction({
            commitCreate: commit,
            remotePush: push,
            pullRequestOpenOrReuse: openOrReuse,
            readSnapshot: async () => createSnapshot({
                head: 'feature/generated',
                upstream: null,
                ahead: 1,
            }),
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'commitPushAndOpenOrReuse',
                base: 'main',
                head: 'feature/manual',
                featureBranch: 'feature/generated',
                commitMessage: 'Should not commit ambiguous branch request',
                title: 'Open generated feature branch',
            },
        });

        expect(response).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(commit).not.toHaveBeenCalled();
        expect(push).not.toHaveBeenCalled();
        expect(openOrReuse).not.toHaveBeenCalled();
    });

    it('blocks explicit base-to-base heads even when another branch is active', async () => {
        const push = vi.fn(async (): Promise<ScmRemoteResponse> => ({ success: true, stdout: '', stderr: '' }));
        const openOrReuse = vi.fn(async (): Promise<ScmPullRequestOpenOrReuseResponse> => ({
            success: true,
            pullRequest: null,
            nextAction: { kind: 'none' },
        }));
        const action = createGitRunStackedPullRequestAction({
            remotePush: push,
            pullRequestOpenOrReuse: openOrReuse,
            readSnapshot: async () => createSnapshot({ head: 'feature/scm-pr-7', upstream: 'origin/feature/scm-pr-7' }),
            now: () => 1234,
        });

        const response = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'pushAndOpenOrReuse',
                base: 'main',
                head: 'main',
                title: 'Do not push base branch explicitly',
            },
        });

        expect(response).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(push).not.toHaveBeenCalled();
        expect(openOrReuse).not.toHaveBeenCalled();
    });

    it('blocks explicit base-to-base heads before committing or opening a pull request', async () => {
        const commit = vi.fn(async (): Promise<ScmCommitCreateResponse> => ({ success: true, commitSha: 'abc123' }));
        const openOrReuse = vi.fn(async (): Promise<ScmPullRequestOpenOrReuseResponse> => ({
            success: true,
            pullRequest: null,
            nextAction: { kind: 'none' },
        }));
        const action = createGitRunStackedPullRequestAction({
            commitCreate: commit,
            pullRequestOpenOrReuse: openOrReuse,
            now: () => 1234,
        });

        const commitResponse = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'commitPushAndOpenOrReuse',
                base: 'main',
                head: 'main',
                commitMessage: 'Should not commit',
            },
        });
        const openResponse = await action.runStacked({
            context,
            request: {
                cwd: '/repo',
                action: 'openOrReuse',
                base: 'main',
                head: 'main',
                title: 'Should not open',
            },
        });

        expect(commitResponse).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(openResponse).toMatchObject({
            success: false,
            errorCode: SCM_OPERATION_ERROR_CODES.INVALID_REQUEST,
        });
        expect(commit).not.toHaveBeenCalled();
        expect(openOrReuse).not.toHaveBeenCalled();
    });
});
