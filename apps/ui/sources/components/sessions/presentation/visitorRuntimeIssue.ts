import { projectSessionRuntimeIssueForVisitorV1, readVisitorFailureCodeV1, type VisitorFailureCodeV1 } from '@happier-dev/protocol/sessions/control/visitorRuntimeIssueV1';
import { projectTeamCredentialRuntimeIssueForSharedSessionV1, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';

/** The two failures a visitor is told apart by: whether writing again can help. Worded by `presentSessionRuntimeIssue`. */
export const VISITOR_FAILURE_COPY = {
    answer_failed: 'session.embedded.answerFailed',
    answer_failed_for_now: 'session.embedded.answerFailedForNow',
} as const satisfies Record<VisitorFailureCodeV1, string>;

export { readVisitorFailureCodeV1 as readVisitorFailureCode };

/**
 * A failed turn as this window may read it. In an embed window the visitor learns that the answer failed and
 * whether writing again can help, never the owner's Provider, account, plan or computer. Applied where a failure
 * enters the App (the Session store, a transcript row). The same rule handles full failures from older Homes
 * and from encrypted transcript rows.
 */
export function readableRuntimeIssue(issue: SessionRuntimeIssueV1): SessionRuntimeIssueV1 {
    return !isEmbedWindowContext() || readVisitorFailureCodeV1(issue.code)
        ? projectTeamCredentialRuntimeIssueForSharedSessionV1(issue)
        : projectSessionRuntimeIssueForVisitorV1(issue);
}
