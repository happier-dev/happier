import { resolveScmReviewBranchPushTarget, type ScmWorkingSnapshot } from '@happier-dev/plugin-sdk/scm';

import type { ScmHostingProviderRef } from '@happier-dev/plugin-sdk/scm/hosting';

import type { ResolvedScmHostingProviderRegistry } from './hostingProviders/types.js';
import type { readForkCheckoutTarget } from './operations/pullRequestForkBranch.js';

type RemoteDetection = Pick<ResolvedScmHostingProviderRegistry, 'detectRemote'>;
type Checkout = Pick<ScmWorkingSnapshot, 'repo' | 'branch'>;
type ForkCheckout = Awaited<ReturnType<typeof readForkCheckoutTarget>>;

export function readUpstreamRepository(
    snapshot: Checkout,
    upstreamRemote: string,
    provider: ScmHostingProviderRef,
    registry: RemoteDetection | undefined,
) {
    const url = snapshot.repo.remotes.find(({ name }) => name === upstreamRemote)?.fetchUrl;
    const source = url ? registry?.detectRemote({ remoteName: upstreamRemote, remoteUrl: url }) : undefined;
    return source?.kind === 'resolved' && source.provider.id === provider.id && source.provider.baseUrl === provider.baseUrl
        ? source.provider.nameWithOwner : undefined;
}

export function readPullRequestHeadRepository(
    snapshot: Checkout,
    provider: ScmHostingProviderRef,
    registry: RemoteDetection | undefined,
    fork: ForkCheckout,
    requested?: string | null,
) {
    const source = fork?.source;
    if (!source || (requested && requested !== snapshot.branch.head && requested !== source.branch)) return undefined;
    return readUpstreamRepository(snapshot, source.remote, provider, registry);
}

/** Translate the current checkout's local name when its mark binds it to a fork. */
export function resolveCheckoutPullRequestHeadBranch(snapshot: Checkout, fork: ForkCheckout, requested?: string | null): string | null {
    if (!requested || requested === snapshot.branch.head) {
        if (fork) return fork.source?.branch ?? snapshot.branch.head;
    }
    return resolvePullRequestHeadBranch(snapshot, requested);
}

/** The branch a pull request of this checkout has on the service. */
export function resolvePullRequestHeadBranch(snapshot: Pick<ScmWorkingSnapshot, 'repo' | 'branch'>, requested?: string | null): string | null {
    const head = requested ?? snapshot.branch.head;
    return head !== null && head === snapshot.branch.head ? resolveScmReviewBranchPushTarget(snapshot)?.branch ?? head : head;
}
