import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/plugin-sdk/protocol';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/plugin-sdk/scm';
import type { SessionPullRequestUpdateV1, SessionPullRequestVisitorTextV1 } from '@happier-dev/channels-protocol/v1';

/** The choice lives in the link's own approval profile: absent until chosen. */
export function visitorTextApprovalProfileId(choice: SessionPullRequestVisitorTextV1): string | null {
    return choice === 'run' ? null : EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID;
}
export function readVisitorTextChoice(approvalProfileId: string | null | undefined): SessionPullRequestVisitorTextV1 | undefined {
    return approvalProfileId === undefined ? undefined : approvalProfileId === EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID ? 'ask' : 'run';
}

/** Only somebody with write access can push a branch of the repository itself. A head whose repository isn't named counts as a fork. */
function isForkUpdate({ head, pullRequest }: SessionPullRequestUpdateV1): boolean {
    return !head.repository || !sameScmHostingRepositoryIdentity(normalizeScmHostingRepositoryIdentity(head.repository),
        normalizeScmHostingRepositoryIdentity({ ...head.repository, repository: pullRequest.repository }));
}

/**
 * The approval profile for work a pull request starts. Comments come only from people with write access, so they follow
 * the owner's settings. On a fork, a check's name and log and the code a review comment quotes are a stranger's text:
 * that work asks until the owner chose otherwise.
 */
export function pullRequestApprovalProfileId(
    update: SessionPullRequestUpdateV1 | undefined, checkWithoutUpdate: boolean, chosen: string | null | undefined,
): string | null | undefined {
    const fork = update === undefined ? checkWithoutUpdate : isForkUpdate(update);
    if (!fork) return chosen;
    const visitorText = update === undefined || update.events.some(event => event.kind === 'inlineComment' || event.kind === 'check');
    if (visitorText) return chosen === undefined ? EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID : chosen;
    return readVisitorTextChoice(chosen) === 'ask' ? undefined : chosen;
}
