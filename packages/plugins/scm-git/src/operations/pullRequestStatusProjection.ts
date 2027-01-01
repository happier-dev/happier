import type {
  HostingProviderRuntimeServices,
  ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';
import type {
  ScmPullRequestAuthState,
  ScmPullRequestStatusProjection,
  ScmWorkingSnapshot,
} from '@happier-dev/plugin-sdk/scm';
import { readCurrentHostingProviderRuntimeServices as readCurrentScmHostingProviderRuntimeServices } from '@happier-dev/plugin-sdk/scm/hosting/runtime';

import type { WorkspaceIntegrationHandlers } from '@happier-dev/plugin-sdk/scm/backend';

import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';
import { readGitWorktreeBranchConfigForOperation } from '../checkoutIdentity.js';
import { buildScmNonInteractiveEnv } from '../providers/shared/nonInteractiveEnv.js';
import { parseGitRemoteVerbose } from '../remoteListParser.js';
import { runScmCommand } from '../runtime.js';
import { readUpstreamRepository, resolveCheckoutPullRequestHeadBranch } from '../reviewBranch.js';
import { readForkCheckoutTarget, readSharedForkCheckoutTargets } from './pullRequestForkBranch.js';
import { DEFAULT_WORKTREE_STATUS_CONCURRENCY } from '../worktreeStatusEnricher.js';
import { defaultPrStatusCache, readPrStatusProjectionScope, type PrStatusCache } from '../hostingProviders/prStatusCache.js';
import type { ResolvedScmHostingProviderRegistry } from '../hostingProviders/types.js';

type ReadWorktreePullRequestStatuses = NonNullable<WorkspaceIntegrationHandlers['readWorktreePullRequestStatuses']>;

export type PullRequestStatusProjectionRegistry = Pick<ResolvedScmHostingProviderRegistry, 'detectRemote' | 'buildCompareUrl'>
    & Partial<Pick<ResolvedScmHostingProviderRegistry, 'diagnostics'>>;

type RegistryOptions = Parameters<NonNullable<HostingProviderRuntimeServices['resolveScmHostingProviderRegistry']>>[0];

export async function resolveDefaultPullRequestStatusProjectionRegistry(options?: RegistryOptions): Promise<ResolvedScmHostingProviderRegistry> {
    const currentServices = readCurrentScmHostingProviderRuntimeServices();
    const currentRegistry = await currentServices?.resolveScmHostingProviderRegistry?.(options);
    if (currentRegistry) {
        return currentRegistry as ResolvedScmHostingProviderRegistry;
    }
    throw new Error('Git SCM operations require a host-injected SCM hosting provider registry resolver.');
}

/** The repository a remote stands for: its provider, and so every pull request number, is read from this address. */
export function readRemoteUrl(remote: ScmWorkingSnapshot['repo']['remotes'][number]): string | null {
    return remote.pushUrl ?? remote.fetchUrl ?? null;
}

/** Status asks for host recognition only for remotes that can contribute to its projection. */
export async function resolveStatusHostingProviderRegistry(remotes: ScmWorkingSnapshot['repo']['remotes']) {
    const statusRemotes = remotes.flatMap(remote => {
        const remoteUrl = readRemoteUrl(remote);
        return remoteUrl ? [{ remoteName: remote.name, remoteUrl }] : [];
    });
    return statusRemotes.length > 0 ? await resolveDefaultPullRequestStatusProjectionRegistry({ statusRemotes }) : undefined;
}

function extractUpstreamRemoteName(upstreamRef: string | null | undefined): string | null {
    if (!upstreamRef) return null;
    const slashIndex = upstreamRef.indexOf('/');
    if (slashIndex <= 0) return null;
    return upstreamRef.slice(0, slashIndex).trim() || null;
}

function selectHostingProvider(
    snapshot: ScmWorkingSnapshot,
    registry: PullRequestStatusProjectionRegistry,
    baseRemote?: string,
): ScmHostingProviderRef | null {
    const remotes = snapshot.repo.remotes;
    const upstreamRemoteName = snapshot.branch.upstreamTarget?.remote ?? extractUpstreamRemoteName(snapshot.branch.upstream);
    const orderedRemotes = baseRemote ? remotes.filter(({ name }) => name === baseRemote) : [
        ...remotes.filter((remote) => remote.name === upstreamRemoteName),
        ...remotes.filter((remote) => remote.name === 'origin' && remote.name !== upstreamRemoteName),
        ...remotes.filter((remote) => remote.name !== upstreamRemoteName && remote.name !== 'origin'),
    ];
    for (const remote of orderedRemotes) {
        const remoteUrl = readRemoteUrl(remote);
        if (!remoteUrl) continue;
        const detected = registry.detectRemote({
            remoteName: remote.name,
            remoteUrl,
        });
        if (detected.kind === 'resolved') {
            return detected.provider as ScmHostingProviderRef;
        }
    }
    return null;
}

export function resolvePullRequestBaseBranch(snapshot: ScmWorkingSnapshot): string | null {
    return snapshot.repo.defaultBranch?.trim() || null;
}

function readAuthState(entry: ReturnType<PrStatusCache['getLastKnownForAnyAuthProfile']>): ScmPullRequestAuthState {
    if (!entry) return 'unknown';
    if (entry.kind === 'success') return 'authenticated';
    if (entry.errorKind === 'auth') return 'authentication_required';
    return 'unknown';
}

export function projectPullRequestStatus(input: Readonly<{
    snapshot: ScmWorkingSnapshot;
    registry?: PullRequestStatusProjectionRegistry;
    cache?: PrStatusCache;
    forkCheckout?: Awaited<ReturnType<typeof readForkCheckoutTarget>>;
    now?: () => number;
}>): ScmWorkingSnapshot {
    const registry = input.registry;
    const cache = input.cache ?? defaultPrStatusCache;
    const provider = registry ? selectHostingProvider(input.snapshot, registry, input.forkCheckout?.baseRemote) : null;
    const scope = provider ? readPrStatusProjectionScope() : undefined;
    const defaultBranch = input.snapshot.repo.defaultBranch ?? (provider ? cache.getRepositoryDefaultBranch({
        workspaceKey: input.snapshot.projectKey,
        repoRootPath: input.snapshot.repo.rootPath ?? input.snapshot.projectKey,
        provider,
    }, scope) : null);
    let snapshot = input.snapshot;
    if (snapshot.repositoryIdentificationFailures !== undefined) {
        const { repositoryIdentificationFailures: _previousFailures, ...current } = snapshot;
        snapshot = current;
    }
    if (defaultBranch && !snapshot.repo.defaultBranch) {
        snapshot = { ...snapshot, repo: { ...snapshot.repo, defaultBranch } };
    }
    const repositoryIdentificationFailures = provider === null && snapshot.repo.remotes.some(readRemoteUrl)
        ? registry?.diagnostics?.flatMap((diagnostic) => diagnostic.repositoryIdentificationFailure ?? []) : undefined;
    const forkSource = input.forkCheckout?.source;
    const headBranch = forkSource?.branch ?? snapshot.branch.head;
    const pullRequestHead = resolveCheckoutPullRequestHeadBranch(snapshot, input.forkCheckout ?? null);
    const baseBranch = resolvePullRequestBaseBranch(snapshot);

    if (!provider || !headBranch || !pullRequestHead) {
        return {
            ...snapshot,
            hostingProvider: provider,
            ...(!repositoryIdentificationFailures?.length ? {} : { repositoryIdentificationFailures }),
            pullRequestStatus: {
                provider,
                headBranch,
                baseBranch,
                openPullRequest: null,
                authState: provider ? 'unknown' : 'unsupported',
                checkedAt: input.now?.() ?? Date.now(),
            },
        };
    }

    const cached = cache.getLastKnownForAnyAuthProfile({
        workspaceKey: snapshot.projectKey,
        repoRootPath: snapshot.repo.rootPath ?? snapshot.projectKey,
        provider,
        headBranch: pullRequestHead,
        ...(forkSource ? { headRepositoryNameWithOwner: readUpstreamRepository(snapshot, forkSource.remote, provider, registry) } : {}),
        state: 'open',
    }, scope);
    const compareUrl = baseBranch && registry && !(input.forkCheckout && provider.kind === 'gitlab')
        ? registry.buildCompareUrl({ provider, base: baseBranch, head: pullRequestHead })
        : { kind: 'unsupported' as const };
    const openPullRequest = cached?.kind === 'success'
        ? cached.pullRequests.find((pr) => pr.headBranch === pullRequestHead && (pr.state === 'open' || pr.state === 'draft'))
            ?? cached.pullRequests.find((pr) => pr.headBranch === pullRequestHead && pr.state === 'unknown') ?? null
        : null;
    const pullRequestStatus: ScmPullRequestStatusProjection = {
        provider,
        headBranch,
        baseBranch,
        openPullRequest,
        composeUrl: compareUrl.kind === 'resolved' ? compareUrl.url : null,
        authState: readAuthState(cached),
        checkedAt: cached?.fetchedAt ?? input.now?.() ?? Date.now(),
        cacheTtlMs: cached ? Math.max(0, cached.expiresAt - (input.now?.() ?? Date.now())) : undefined,
    };

    return {
        ...snapshot,
        hostingProvider: provider,
        pullRequestStatus,
    };
}

async function readCheckoutRemotes(cwd: string): Promise<ScmWorkingSnapshot['repo']['remotes'] | null> {
    const result = await runScmCommand({ bin: 'git', cwd, args: ['remote', '-v'], timeoutMs: 10_000, env: buildScmNonInteractiveEnv() });
    return result.success ? parseGitRemoteVerbose(result.stdout) : null;
}

/**
 * Worktrees share the repository's remotes, except one whose own configuration can name others;
 * otherwise only its branch, upstream and observation key differ.
 */
export const readGitWorktreePullRequestStatuses: ReadWorktreePullRequestStatuses = async ({ context, snapshot, worktrees }) => {
    const readBranchConfig = readGitWorktreeBranchConfigForOperation(context);
    const ownConfig = await Promise.all(worktrees.map(({ path }) => readBranchConfig(path)));
    const sharedPath = worktrees.find((_, index) => !ownConfig[index])?.path;
    // The snapshot's own checkout may be the one with different remotes.
    const snapshotHasOwnConfig = snapshot.repo.rootPath !== null && Boolean(sharedPath) && await readBranchConfig(snapshot.repo.rootPath);
    const shared = sharedPath && snapshotHasOwnConfig ? await readCheckoutRemotes(sharedPath) : snapshot.repo.remotes;
    const remotesByIndex = await mapWithConcurrency(worktrees, DEFAULT_WORKTREE_STATUS_CONCURRENCY,
        async ({ path }, index) => (ownConfig[index] ? await readCheckoutRemotes(path) : shared));
    const registry = await resolveStatusHostingProviderRegistry([...new Set(remotesByIndex)].flatMap(remotes => remotes ?? []));
    const readSharedFork = registry && sharedPath && worktrees.some(({ branch }, index) => branch && !ownConfig[index])
        ? await readSharedForkCheckoutTargets(snapshotHasOwnConfig ? sharedPath : snapshot.repo.rootPath ?? sharedPath) : readForkCheckoutTarget;
    const result = await mapWithConcurrency(worktrees, DEFAULT_WORKTREE_STATUS_CONCURRENCY, async (worktree, index) => {
        const remotes = remotesByIndex[index];
        if (!remotes) return null;
        const checkout: ScmWorkingSnapshot = {
            ...snapshot,
            projectKey: worktree.projectKey,
            repo: { ...snapshot.repo, rootPath: worktree.path, remotes },
            branch: { ...snapshot.branch, head: worktree.branch, upstream: worktree.upstream },
        };
        const status = projectPullRequestStatus({
            ...(registry ? { registry } : {}),
            snapshot: checkout,
            forkCheckout: registry ? await (ownConfig[index] ? readForkCheckoutTarget : readSharedFork)(worktree.path, worktree.branch) : null,
        }).pullRequestStatus;
        return status ? { path: worktree.path,
            pullRequestStatus: { openPullRequest: status.openPullRequest, authState: status.authState } } : null;
    });
    return result.filter(entry => entry !== null);
};
