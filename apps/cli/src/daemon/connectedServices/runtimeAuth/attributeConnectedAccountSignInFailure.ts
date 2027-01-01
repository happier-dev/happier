import {
  isSessionRuntimeIssueSignInFailure,
  type SessionRuntimeIssueV1,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import type { ConnectedServiceChildSelection } from '../connectedServiceChildEnvironment';

type ConnectedAccount = NonNullable<NonNullable<SessionRuntimeIssueV1['usageLimit']>['connectedService']>;

/** A selected service can identify the account even when the Agent only reports that sign-in failed. */
export function attributeConnectedAccountSignInFailure(
  issue: SessionRuntimeIssueV1,
  selections: Iterable<ConnectedServiceChildSelection>,
): SessionRuntimeIssueV1 {
  const reported = issue.usageLimit?.connectedService;
  if (!isSessionRuntimeIssueSignInFailure(issue) || issue.teamCredential) return issue;
  if (reported?.profileId || reported?.groupId) return withConnectedAccountSignInFailure(issue, reported);
  const serviceId = reported?.serviceId;
  const candidates = [...selections].filter(selection => !serviceId || selection.serviceId === serviceId);
  const selection = candidates.length === 1 ? candidates[0] : undefined;
  return selection?.kind === 'profile'
    ? withConnectedAccountSignInFailure(issue, { serviceId: selection.serviceId, profileId: selection.profileId, groupId: null })
    : issue;
}

export function withConnectedAccountSignInFailure(issue: SessionRuntimeIssueV1, connectedService: ConnectedAccount): SessionRuntimeIssueV1 {
  return { ...issue, usageLimit: {
    v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'manual',
    ...issue.usageLimit,
    limitCategory: 'auth_invalid',
    connectedService,
  } };
}
