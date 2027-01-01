import type {
  HostingProviderPullRequestCheckoutCapability,
  HostingProviderPullRequestCheckoutReferenceMetadata as PullRequestCheckoutMetadata,
  ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';
import type {
  ScmOperationErrorCode,
  ScmPullRequestCheckoutRequest,
  ScmPullRequestCheckoutResponse,
  ScmPullRequestPrepareWorktreeRequest,
  ScmPullRequestPrepareWorktreeResponse,
  ScmPullRequestReference,
  ScmWorkingSnapshot,
} from '@happier-dev/plugin-sdk/scm';
import { projectScmBackendFailure } from '@happier-dev/plugin-sdk/scm/backend';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';
import { type HostingProviderRuntimeServices as ScmHostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting';
import { readCurrentHostingProviderRuntimeServices as readCurrentScmHostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting/runtime';

import type { ScmBackendContext } from '../types.js';
import { getGitSnapshot } from '../repository.js';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { runScmCommand } from '../runtime.js';
import { createCheckoutBranch, prepareDeletedForkCheckoutBranch, prepareForkCheckoutBranch } from './pullRequestForkBranch.js';
import { mapGitErrorCode, sameGitRemoteTarget } from '../remote.js';
import { fetchGitRemoteCheckoutRef, trackFetchedRemoteBranch } from './fetchRemoteCheckoutRef.js';
import type { ResolvedScmHostingProviderRegistry } from '../hostingProviders/types.js';
import { classifyHostingProviderError } from '../hostingProviders/providerFailure.js';
import { readRemoteUrl, resolveDefaultPullRequestStatusProjectionRegistry } from './pullRequestStatusProjection.js';
import { realizeGitWorkspaceCheckout, resolveGitRepoRoot, resolveGitWorktreesRoot } from '../workspaceIntegration.js';
import {
    assertGitWorkspaceCheckoutMutationPathsAuthorized,
    fetchGitSourceRef,
    resolveGitExistingBranchWorktreePath,
} from './materializeGitWorkspaceCheckout.js';
import type {
    ScmWorkspaceIntegrationWorkspaceCheckoutRealizationInput,
    ScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult,
} from '../types.js';

export type GitPullRequestCheckoutOperations = Readonly<{
    checkout(input: Readonly<{
        context: ScmBackendContext;
        request: ScmPullRequestCheckoutRequest;
    }>): Promise<ScmPullRequestCheckoutResponse>;
    prepareWorktree(input: Readonly<{
        context: ScmBackendContext;
        request: ScmPullRequestPrepareWorktreeRequest;
    }>): Promise<ScmPullRequestPrepareWorktreeResponse>;
}>;

type PullRequestCheckoutRegistry = Pick<ResolvedScmHostingProviderRegistry, 'getPullRequestCheckout'>;

type GitPullRequestCheckoutOperationDeps = Readonly<{
    registry?: PullRequestCheckoutRegistry;
    runtimeServices?: ScmHostingProviderRuntimeServices;
    readSnapshot?: (input: Readonly<{ context: ScmBackendContext }>) => Promise<ScmWorkingSnapshot | null>;
    realizeWorkspaceCheckout?: (
        input: ScmWorkspaceIntegrationWorkspaceCheckoutRealizationInput,
    ) => Promise<ScmWorkspaceIntegrationWorkspaceCheckoutRealizationResult>;
}>;

function errorResponse(
    error: string,
    errorCode: ScmOperationErrorCode,
    details?: ReturnType<typeof classifyHostingProviderError>['details'],
): ScmPullRequestCheckoutResponse & ScmPullRequestPrepareWorktreeResponse {
    return { success: false, error, errorCode, ...details };
}

function resolveProvider(snapshot: ScmWorkingSnapshot): ScmHostingProviderRef | null {
    const provider = snapshot.hostingProvider ?? snapshot.pullRequestStatus?.provider ?? null;
    if (!provider) return null;
    return {
        ...provider,
        urlSafety: provider.urlSafety ?? { allowedSchemes: ['https:'] },
    };
}

function validateBranchName(branch: string): { ok: true } | { ok: false; error: string } {
    if (!branch.trim()) return { ok: false, error: 'Pull request branch is required' };
    if (
        branch !== branch.trim()
        || branch.startsWith('-')
        || branch.startsWith('+')
        || branch.startsWith('.')
        || branch.startsWith('/')
        || branch.endsWith('/')
        || branch.endsWith('.')
        || branch.endsWith('.lock')
        || branch.includes('\\')
        || branch.includes('//')
        || branch.includes('@{')
        || branch.includes('..')
        || /[\s\0-\x1f\x7f:~^?*\[]/.test(branch)
    ) {
        return { ok: false, error: 'Pull request branch contains unsupported syntax' };
    }
    return { ok: true };
}

/**
 * Where the selected repository's refs are fetched. A remote can fetch from one repository and push to another, and
 * the pull request was selected in the one it pushes to: then take the remote that fetches from it, or its address.
 */
function resolvePullRequestFetchSource(
    snapshot: ScmWorkingSnapshot,
    provider: ScmHostingProviderRef,
): Readonly<{ remoteName?: string; repositoryUrl?: string }> {
    const remotes = snapshot.repo.remotes ?? [];
    const remoteName = provider.remoteName ?? remotes[0]?.name;
    const selected = remotes.find((remote) => remote.name === remoteName);
    const repositoryUrl = selected ? readRemoteUrl(selected) : null;
    if (!selected?.fetchUrl || !repositoryUrl || sameGitRemoteTarget(selected.fetchUrl, repositoryUrl)) return { remoteName };
    const reaching = remotes.find(({ fetchUrl }) => fetchUrl && sameGitRemoteTarget(fetchUrl, repositoryUrl));
    return reaching ? { remoteName: reaching.name } : { repositoryUrl };
}

async function readRef(input: Readonly<{ cwd: string; ref: string }>): Promise<string | null> {
    const result = await runScmCommand({
        bin: 'git',
        cwd: input.cwd,
        args: ['rev-parse', '--verify', input.ref],
        timeoutMs: 10_000,
        env: buildScmNonInteractiveEnv(),
    });
    return result.success ? result.stdout.trim() || null : null;
}

export function createGitPullRequestCheckoutOperations(
    deps?: GitPullRequestCheckoutOperationDeps,
): GitPullRequestCheckoutOperations {
    function readRuntimeServices(): ScmHostingProviderRuntimeServices {
        if (deps?.runtimeServices) return deps.runtimeServices;
        const currentServices = readCurrentScmHostingProviderRuntimeServices();
        if (currentServices) return currentServices;
        if (deps?.registry) return {};
        throw new Error('Git SCM pull request checkout requires host-injected SCM hosting provider runtime services.');
    }

    const readSnapshot = deps?.readSnapshot ?? (async ({ context }) => {
        const response = await getGitSnapshot({ context });
        return response.success ? response.snapshot ?? null : null;
    });

    async function readRegistry(): Promise<PullRequestCheckoutRegistry> {
        return deps?.registry ?? await resolveDefaultPullRequestStatusProjectionRegistry();
    }

    async function resolveCheckoutMetadata(input: Readonly<{
        context: ScmBackendContext;
        reference: ScmPullRequestReference;
    }>): Promise<
        | Readonly<{
            snapshot: ScmWorkingSnapshot;
            provider: ScmHostingProviderRef;
            metadata: PullRequestCheckoutMetadata;
            branch: string;
        }>
        | Readonly<{ error: ScmPullRequestCheckoutResponse & ScmPullRequestPrepareWorktreeResponse }>
    > {
        const snapshot = await readSnapshot({ context: input.context });
        if (!snapshot) {
            return { error: errorResponse('SCM status snapshot is unavailable', SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE) };
        }
        const provider = resolveProvider(snapshot);
        if (!provider) {
            return { error: errorResponse('No supported SCM hosting provider detected for this repository', SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED) };
        }
        const adapter: HostingProviderPullRequestCheckoutCapability | undefined =
            (await readRegistry()).getPullRequestCheckout(provider.id);
        if (!adapter) {
            return { error: errorResponse('SCM hosting provider does not support pull request checkout', SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED) };
        }
        const resolveCheckoutReference = adapter.resolvePullRequestCheckoutReference;
        let metadata: PullRequestCheckoutMetadata;
        try {
            metadata = await resolveCheckoutReference({
                provider,
                reference: input.reference,
                runtimeServices: readRuntimeServices(),
            });
        } catch (error) {
            const failure = classifyHostingProviderError(error);
            return { error: errorResponse(failure.message, failure.code, failure.details) };
        }
        const branch = metadata.branch ?? metadata.pullRequest?.headBranch;
        if (!branch) {
            return { error: errorResponse('Pull request checkout metadata did not include a branch', SCM_OPERATION_ERROR_CODES.INVALID_REQUEST) };
        }
        const branchValidation = validateBranchName(branch);
        if (!branchValidation.ok) {
            return { error: errorResponse(branchValidation.error, SCM_OPERATION_ERROR_CODES.INVALID_REQUEST) };
        }
        return { snapshot, provider, metadata, branch };
    }

    async function prepareProviderCheckoutBranch(input: Readonly<{
        context: ScmBackendContext;
        snapshot: ScmWorkingSnapshot;
        provider: ScmHostingProviderRef;
        metadata: PullRequestCheckoutMetadata;
        branch: string;
        requireRemoteRef: boolean;
        authorizeBranch?: (branch: string) => Promise<void>;
    }>): Promise<string | (ScmPullRequestCheckoutResponse & ScmPullRequestPrepareWorktreeResponse)> {
        if (!input.metadata.remoteRef) {
            return input.requireRemoteRef || input.metadata.pullRequest?.isCrossRepository
                ? errorResponse('Pull request checkout metadata did not include a provider checkout ref', SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED)
                : input.branch;
        }

        const source = resolvePullRequestFetchSource(input.snapshot, input.provider);
        const fetched = await fetchGitRemoteCheckoutRef({ context: input.context, snapshot: input.snapshot, ...source,
            remoteRef: input.metadata.remoteRef });
        if (!fetched.success) return { ...fetched, ...errorResponse(
            fetched.error ?? 'Remote ref fetch failed', fetched.errorCode ?? SCM_OPERATION_ERROR_CODES.COMMAND_FAILED) };

        const { pullRequest } = input.metadata;
        if (pullRequest?.isCrossRepository) {
            const headSha = await readRef({ cwd: input.context.cwd, ref: 'FETCH_HEAD' });
            const baseRemote = input.provider.remoteName;
            if (!headSha || !baseRemote) {
                return errorResponse('The pull request does not identify a checkout target', SCM_OPERATION_ERROR_CODES.REMOTE_UPSTREAM_REQUIRED);
            }
            const checkout = { cwd: input.context.cwd, branch: input.branch, headSha, baseRemote, authorizeBranch: input.authorizeBranch };
            if (!pullRequest.headRepositoryNameWithOwner) {
                if (pullRequest.number == null) {
                    return errorResponse('Pull request checkout metadata did not include a number', SCM_OPERATION_ERROR_CODES.INVALID_REQUEST);
                }
                return prepareDeletedForkCheckoutBranch({ ...checkout, number: pullRequest.number }).catch(projectScmBackendFailure);
            }
            return prepareForkCheckoutBranch({
                ...checkout,
                repository: pullRequest.headRepositoryNameWithOwner,
                source: {
                    deployment: input.provider.baseUrl,
                    remotes: input.snapshot.repo.remotes,
                    async fetchTip(cloneUrl) {
                        const source = await fetchGitSourceRef({ repoRoot: input.context.cwd, cloneUrl, ref: `refs/heads/${input.branch}` });
                        return source.commitSha;
                    },
                },
            }).catch(projectScmBackendFailure);
        }

        const existingBranchSha = await readRef({ cwd: input.context.cwd, ref: `refs/heads/${input.branch}` });
        if (existingBranchSha) {
            const fetchedSha = await readRef({ cwd: input.context.cwd, ref: 'FETCH_HEAD' });
            if (fetchedSha && existingBranchSha !== fetchedSha) {
                return errorResponse(
                    'A local branch with the pull request name already exists at a different commit',
                    SCM_OPERATION_ERROR_CODES.CONFLICTING_WORKTREE,
                );
            }
            return input.branch;
        }

        const created = await createCheckoutBranch(input.context.cwd, input.branch, 'FETCH_HEAD');
        if (!created.success) {
            return errorResponse(created.stderr || 'Pull request branch creation failed', mapGitErrorCode(created.stderr));
        }
        const { remoteName } = source;
        if (remoteName && input.metadata.pullRequest?.isCrossRepository === false) {
            const commitSha = await readRef({ cwd: input.context.cwd, ref: `refs/heads/${input.branch}` });
            if (commitSha) await trackFetchedRemoteBranch({ cwd: input.context.cwd, remoteName, branch: input.branch, commitSha });
        }
        return input.branch;
    }

    return Object.freeze({
        async checkout({ context, request }) {
            const resolved = await resolveCheckoutMetadata({
                context,
                reference: request.prReference,
            });
            if ('error' in resolved) return resolved.error;
            const { snapshot, provider, metadata } = resolved;
            const branch = await prepareProviderCheckoutBranch({
                context, snapshot, provider, metadata, branch: resolved.branch, requireRemoteRef: true,
            });
            if (typeof branch !== 'string') return branch;

            const switched = await runScmCommand({
                bin: 'git',
                cwd: context.cwd,
                args: ['switch', branch],
                timeoutMs: 60_000,
                env: buildScmNonInteractiveEnv(),
            });
            if (!switched.success) {
                return errorResponse(switched.stderr || 'Pull request branch checkout failed', mapGitErrorCode(switched.stderr));
            }
            return {
                success: true,
                pullRequest: metadata.pullRequest,
                branch,
                headSha: metadata.headSha,
                baseSha: metadata.baseSha,
            };
        },
        async prepareWorktree({ context, request }) {
            const resolved = await resolveCheckoutMetadata({
                context,
                reference: request.prReference,
            });
            if ('error' in resolved) return resolved.error;
            const { snapshot, provider, metadata } = resolved;
            const repoRoot = resolveGitRepoRoot(context);
            const worktreesRoot = request.mode === 'local' ? null : await resolveGitWorktreesRoot(repoRoot);
            let targetPath = context.cwd;
            async function authorizeBranch(branchName: string) {
                targetPath = worktreesRoot
                    ? await resolveGitExistingBranchWorktreePath({ worktreesRoot, branchName,
                        assertFilesystemPathAuthorized: context.assertFilesystemPathAuthorized })
                    : context.cwd;
                await assertGitWorkspaceCheckoutMutationPathsAuthorized({
                    repoRoot, targetPath, branchName, branchMode: 'existing',
                    assertFilesystemPathAuthorized: context.assertFilesystemPathAuthorized,
                });
            }
            if (!metadata.pullRequest?.isCrossRepository) await authorizeBranch(resolved.branch);
            const branch = await prepareProviderCheckoutBranch({
                context, snapshot, provider, metadata, branch: resolved.branch, requireRemoteRef: false, authorizeBranch,
            });
            if (typeof branch !== 'string') return branch;
            const realizeWorkspaceCheckout = deps?.realizeWorkspaceCheckout ?? realizeGitWorkspaceCheckout;
            const realized = await realizeWorkspaceCheckout({
                context,
                workspaceCheckoutRealization: {
                    kind: 'git_worktree',
                    sourcePath: request.sourcePath,
                    displayName: branch,
                    baseRef: branch,
                    branchMode: 'existing',
                    targetPath,
                },
            });
            return {
                success: true,
                targetPath: realized.targetPath,
                branch,
                pullRequest: metadata.pullRequest,
            };
        },
    });
}

const gitPullRequestCheckoutOperations = createGitPullRequestCheckoutOperations();

export const gitPullRequestCheckout = gitPullRequestCheckoutOperations.checkout;
export const gitPullRequestPrepareWorktree = gitPullRequestCheckoutOperations.prepareWorktree;
