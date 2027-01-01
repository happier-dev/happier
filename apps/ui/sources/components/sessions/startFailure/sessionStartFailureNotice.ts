import { createContext } from 'react';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { isSessionNativeConversationUnreachable, isSessionSharedModelAccessRemoved, presentSessionRuntimeIssue, presentSessionStartupFailureCause, presentSessionStartupFailureRecovery, presentSessionTeamCredentialBindingRejection } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import type { ProviderConnectionReviewRecovery } from '@/providers/connection/recovery';
import { describeSessionSharedModelRefusal, type SharedModelSession } from '@/providers/connection/sharedModelRefusal';
import { t, type TranslationKeyNoParams } from '@/text';

export type SessionStartFailureNotice = Readonly<{
    code: string;
    /** The localized cause and recovery step for the closed startup failure. */
    message: string;
    retryable: boolean;
    /**
     * The native conversation the Session resumes is gone, so retrying cannot succeed; the history it
     * still has continues in a new Session through Replay.
     */
    continuesWithHistory: boolean;
    title?: string;
    providerRecovery?: ProviderConnectionReviewRecovery;
    recovery?: 'choose_account' | 'choose_model';
    /** A queued message above the notice already says `message`; the notice then only says that the Session didn't start. */
    causeStatedByMessage?: true;
    /** The stored issue the notice states; its raw cause stays one press away under the notice. */
    issue: SessionRuntimeIssueV1;
}>;

/**
 * Some Agents ask for their conversation only with the first message. That message's refusal then says it is
 * gone, while the Session already runs.
 */
export function readConversationGoneIssue(refusal: SessionRuntimeIssueV1 | null | undefined): SessionRuntimeIssueV1 | null {
    return refusal && isSessionNativeConversationUnreachable(refusal.code) ? refusal : null;
}

/** The causes whose step tells the person to send the message again; with a queued message the step is its Deliver. */
const QUEUED_INPUT_CAUSE_KEYS: Readonly<Partial<Record<string, TranslationKeyNoParams>>> = {
    team_credential_binding_not_current: 'session.startFailure.queuedInputCause.team_credential_binding_not_current',
};

/** The Agent can't work in the Session's permission mode; its step is another mode. */
const PERMISSION_MODE_CAUSES: ReadonlySet<string> = new Set([
    'agent_tool_list_unsupported', 'acp_permission_intent_unsupported', 'cloud_permission_policy_unsupported',
]);

/** The next start no longer runs into this failure's cause: the person chose another mode or model since. */
function hasChangedCauseSince(
    issue: SessionRuntimeIssueV1,
    chosen: Readonly<{ permissionModeUpdatedAt?: number | null; modelModeUpdatedAt?: number | null }>,
    choosesModel: boolean,
): boolean {
    const changedAt = PERMISSION_MODE_CAUSES.has(issue.code) ? chosen.permissionModeUpdatedAt
        : choosesModel ? chosen.modelModeUpdatedAt : null;
    return typeof changedAt === 'number' && changedAt > issue.occurredAt;
}

/**
 * A Session that never reached a running runtime keeps the closed startup cause on its primary issue.
 * Only those causes explain "couldn't start"; a failure after a successful start (usage limits,
 * session errors) belongs to its own recovery surface.
 */
export function resolveSessionStartFailureNotice(input: Readonly<{
    issue: SessionRuntimeIssueV1 | null | undefined;
    sessionActive: boolean;
    /** The Session itself, where the message is shown: its model may run through the computer of the person who shares it. */
    session?: SharedModelSession;
    configuredAgentTitle?: string;
    appliedProviderBinding?: NonNullable<Parameters<typeof presentSessionRuntimeIssue>[1]>['appliedProviderBinding'];
    /**
     * A queued message waits to be delivered (`offersPendingDeliverAndResume`): a cause whose step is "send it
     * again" names that row's Deliver step instead, so following it never sends the message twice.
     */
    queuedInputDeliverable?: boolean;
    /** From `readConversationGoneIssue`: a running Session can't go on either once its conversation is gone. */
    conversationGoneIssue?: SessionRuntimeIssueV1 | null;
    /** The Session's own stamps of its current mode and model, for a notice that ends with a new choice. */
    permissionModeUpdatedAt?: number | null;
    modelModeUpdatedAt?: number | null;
}>): SessionStartFailureNotice | null {
    const issue = input.conversationGoneIssue ?? (input.sessionActive ? null : input.issue);
    if (!issue || issue.scope !== 'primary_session' || issue.status !== 'failed') return null;
    const sharedModelAccessRemoved = isSessionSharedModelAccessRemoved(issue.code, issue);
    // The failed turn's withdrawal also explains why this stopped Session cannot go on with its model.
    if (issue.failureCause?.phase === 'turn' && !sharedModelAccessRemoved) return null;
    const runtimeFailure = presentSessionRuntimeIssue(issue, { appliedProviderBinding: input.appliedProviderBinding });
    const choosesModel = runtimeFailure.recoveryAction === 'choose_model';
    if (hasChangedCauseSince(issue, input, choosesModel)) return null;
    const queuedStepKey = input.queuedInputDeliverable ? QUEUED_INPUT_CAUSE_KEYS[issue.code] : undefined;
    const startupRecovery = presentSessionStartupFailureRecovery([issue.code]);
    const message = sharedModelAccessRemoved ? presentSessionTeamCredentialBindingRejection('access_removed')
        : queuedStepKey ? t(queuedStepKey) : startupRecovery?.message
            ?? describeSessionSharedModelRefusal(issue.code, issue.failureCause, input.session) ?? presentSessionStartupFailureCause(issue.code, issue, undefined, undefined, undefined, input.configuredAgentTitle);
    const providerFailure = !sharedModelAccessRemoved && input.appliedProviderBinding ? runtimeFailure.providerFailure : null;
    return message === null ? null : {
        code: issue.code,
        message,
        ...(providerFailure ? { title: providerFailure.sourceLabel, providerRecovery: providerFailure.recovery } : {}),
        ...(startupRecovery?.recovery === 'choose_account' ? { recovery: startupRecovery.recovery }
            : choosesModel ? { recovery: 'choose_model' as const } : {}),
        retryable: !sharedModelAccessRemoved && issue.failureCause?.retryable !== false && !providerFailure
            && issue.code !== 'codex_refresh_free_auth_unsupported' && issue.code !== 'plugin_disabled'
            && issue.failureCause?.failureReason !== 'model_selection_required',
        continuesWithHistory: isSessionNativeConversationUnreachable(issue.code),
        issue,
    };
}

/**
 * The notice is the one voice for a start that failed: the transcript row the host committed for that
 * same failure defers to it while it is shown, and reads as history once the Session recovers.
 */
export const VisibleSessionStartFailureContext = createContext<Pick<SessionRuntimeIssueV1, 'code' | 'occurredAt'> | null>(null);
