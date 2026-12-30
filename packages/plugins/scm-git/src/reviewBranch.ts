import { resolveScmReviewBranchPushTarget, type ScmWorkingSnapshot } from '@happier-dev/plugin-sdk/scm';

/** The branch a pull request of this checkout has on the service. */
export function resolvePullRequestHeadBranch(snapshot: Pick<ScmWorkingSnapshot, 'repo' | 'branch'>, requested?: string | null): string | null {
    const head = requested ?? snapshot.branch.head;
    return head !== null && head === snapshot.branch.head ? resolveScmReviewBranchPushTarget(snapshot)?.branch ?? head : head;
}
