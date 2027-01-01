import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { ProviderBrokerAdmissionFailureCodeV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';

import {
    credentialApprovalFailureMessage,
    formatLimitResetUtc,
    limitMetricLabel,
} from '@/components/settings/teams/credentials/teamCredentialPresentation';
import { t } from '@/text';
import { isTeamCredentialShareAgainReason, teamCredentialOwnerHandoffLabel, teamCredentialReconnectPresentation, teamCredentialShareRefusalForMember } from '@/components/settings/teams/credentials/sourceHealthPresentation';

import { isSessionSharedModelAccessRemoved, presentSessionTeamCredentialBindingRejection, readExecutionRunTeamCredentialRejection } from './sessionRuntimeIssuePresentation';

export type SessionTeamCredentialDenialPresentation = Readonly<{
    kind: 'team-credential-denied';
    action: 'choose-model';
    /** The shared credential the requester selected, when the refusal named one. */
    resourceId: string | null;
    title: string;
    body?: string;
    /** The refusal in one line, for a place that shows no second text: the title, and its reason where the title isn't one. */
    line: string;
    actionLabel: string;
}>;

/**
 * What a member is told when the Home broker refuses a request made with a
 * shared Team credential.
 *
 * The classifier already turned the broker's typed 403 into
 * `source: 'team_credential'` plus the recipient-safe facts; without this arm the
 * member only ever saw the runtime's sanitized preview and could not tell *which*
 * shared credential refused, why, or when an exhausted allowance returns.
 *
 * No copy is invented here. The admission code reads in the same words the
 * credential surfaces already use (`credentialApprovalFailureMessage`), and an
 * exhausted ceiling names its measure and reset through the same two helpers the
 * model picker renders. A refusal without resource attribution can carry its
 * closed reason in the Session issue's failure cause.
 */
export function presentSessionTeamCredentialDenial(input: Readonly<{
    issue: SessionRuntimeIssueV1 | null | undefined;
    /** Display name of that credential, when this viewer's catalog carries it. */
    resolveResourceDisplayName: (resourceId: string) => string | null;
    /** Who shared it, when this viewer's catalog says so. */
    resolveSourceOwnerName?: (resourceId: string) => string | null;
}>): SessionTeamCredentialDenialPresentation | null {
    const issue = input.issue;
    if (!issue || issue.source !== 'team_credential' && !issue.teamCredential) return null;
    const denial = issue.teamCredential ?? null;
    const resourceId = denial?.resourceId ?? null;
    const usageLimit = denial?.usageLimit ?? null;
    const reason = denial?.reasonCode
        ?? ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(issue.failureCause?.code).data
        // Shared history keeps only the closed code, without the lender's own state.
        ?? ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(issue.code).data;
    // A refused message means this person can no longer use the credential, whoever manages it.
    const bindingReason = isSessionSharedModelAccessRemoved(issue.code, issue) ? 'access_removed'
        : reason === undefined
            ? readExecutionRunTeamCredentialRejection(issue.failureCause?.code, issue.failureCause?.providerErrorCode)?.reason
            : undefined;
    const reconnect = teamCredentialReconnectPresentation(reason);
    const sourceOwner = resourceId === null ? null : input.resolveSourceOwnerName?.(resourceId);
    const shareRefusal = teamCredentialShareRefusalForMember(reason, sourceOwner, issue.failureCause?.actionCause);
    const shareTitle = reason === 'resource_changed' ? presentSessionTeamCredentialBindingRejection(reason)
        : reason === 'disabled' || reason === 'shared_connection_off' || reason === 'shared_connection_changed'
            || isTeamCredentialShareAgainReason(reason) ? shareRefusal : null;
    const details = [
        resourceId === null ? null : input.resolveResourceDisplayName(resourceId),
        // A reconnect refusal is its title; the body adds only who can reconnect it.
        bindingReason ? presentSessionTeamCredentialBindingRejection(bindingReason)
            : reason === undefined || shareTitle ? null : reconnect ? teamCredentialOwnerHandoffLabel()
                : shareRefusal ?? credentialApprovalFailureMessage(reason) ?? reason,
        usageLimit?.metric === undefined ? null : limitMetricLabel(usageLimit.metric),
        usageLimit?.remaining === undefined ? null : t('teams.credentials.limits.remaining', { remaining: usageLimit.remaining }),
        usageLimit === null ? null : formatLimitResetUtc(usageLimit.resetsAtUtc),
    ].filter((part): part is string => Boolean(part));
    const title = reconnect?.title ?? shareTitle ?? t(reason === 'broker_unavailable'
        ? 'teams.credentials.sessionBrokerUnreachableTitle'
        : 'teams.credentials.sessionDeniedTitle');
    const body = details.join(' · ');
    return {
        kind: 'team-credential-denied',
        action: 'choose-model',
        resourceId,
        title,
        ...(body ? { body } : {}),
        line: shareTitle || !body ? title : `${title} · ${body}`,
        actionLabel: t('session.providerBinding.chooseModelAction'),
    };
}
