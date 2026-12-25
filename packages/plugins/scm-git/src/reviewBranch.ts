import type { ScmWorkingSnapshot } from '@happier-dev/plugin-sdk/scm';

const REVIEW_BRANCH_PREFIX = 'review/';

/** The branch a review works on when the person has the source branch itself checked out elsewhere. */
export function reviewBranchNameFor(sourceBranch: string): string {
    return `${REVIEW_BRANCH_PREFIX}${sourceBranch}`;
}

/**
 * The remote branch that a review folder's own branch stands for: `review/<name>` following `<name>`. Its commits and
 * its pull request belong there. Any other branch that follows one of another name (a feature branch following main)
 * is the person's own arrangement, and so is a `review/main` that follows the main branch: nothing is sent there.
 */
export function readFollowedReviewBranch(snapshot: Pick<ScmWorkingSnapshot, 'repo' | 'branch'>): Readonly<{ remote: string; branch: string }> | null {
    const { detached, head, upstream } = snapshot.branch;
    const separator = upstream?.indexOf('/') ?? -1;
    if (detached || !upstream || separator <= 0) return null;
    const branch = upstream.slice(separator + 1);
    if (head !== reviewBranchNameFor(branch) || branch === snapshot.repo.defaultBranch) return null;
    return { remote: upstream.slice(0, separator), branch };
}

/** The branch a pull request of this checkout has on the service. */
export function resolvePullRequestHeadBranch(snapshot: Pick<ScmWorkingSnapshot, 'repo' | 'branch'>, requested?: string | null): string | null {
    const head = requested ?? snapshot.branch.head;
    return head !== null && head === snapshot.branch.head ? readFollowedReviewBranch(snapshot)?.branch ?? head : head;
}
