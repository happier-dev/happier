import type { ActionExecutionOptions, PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk/protocol';
import { deliverSessionInputV1, renderSessionInputContextPromptV1, type SessionInputForgeEvidenceV1 } from '@happier-dev/plugin-sdk/sessions';
import type { TriageFailedPullRequestChecksV1 } from '@happier-dev/triage-sources/ui';

export type TriageFailedCheckFixTarget = Readonly<{
    sessionId: string;
    working: boolean;
    agentLabel?: string;
}>;

export type TriageFailedCheckFixResult =
    | Readonly<{ kind: 'sent' | 'atWork' }>
    | Readonly<{ kind: 'choiceNeeded'; seed: string; reason?: string }>
    /** `notStarted`: the Session has the message, but its Agent didn't start. `unknown`: whether it arrived isn't known. */
    | Readonly<{ kind: 'failed'; reason: string; delivery: 'notStarted' | 'unknown' }>;

type Execute = (action: 'session.message.send', value: PluginActionInputById['session.message.send'],
    options?: ActionExecutionOptions) => Promise<PluginActionResultById['session.message.send']>;

export function resolveTriageFailedCheckSession(input: Readonly<{
    taskAttemptSessionIds: readonly string[];
    linkedSessionIds: readonly string[] | null;
}>): string | null {
    const candidates = [...new Set(input.taskAttemptSessionIds.length ? input.taskAttemptSessionIds : input.linkedSessionIds)];
    return candidates.length === 1 ? candidates[0]! : null;
}

function byId(a: { id: string }, b: { id: string }): number {
    return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

export function triageFailedCheckFixKey(failure: TriageFailedPullRequestChecksV1): string {
    return `triage.failed-pr-checks:${computeSha256HexDigest(JSON.stringify([
        failure.repository, failure.pullRequestNumber, failure.head, [...new Set(failure.checks.map(check => check.id))].sort(),
    ]))}`;
}

export function describeTriageFailedChecks(failure: TriageFailedPullRequestChecksV1): string {
    const repository = failure.repositoryLabel === undefined ? failure.repository
        : `${failure.repositoryLabel} (${failure.repository})`;
    const rows = [...failure.checks].sort(byId).map((check) => [
        `${check.name} (check ${check.id})`, check.link, check.excerpt,
    ].filter(Boolean).join('\n'));
    return [`Pull request #${failure.pullRequestNumber} in ${repository}`, `Failed head: ${failure.head}`, ...rows].join('\n\n');
}

export function buildTriageFailedCheckEvidence(seed: string): SessionInputForgeEvidenceV1 {
    return { v: 1, items: [{ source: { kind: 'pullRequest', label: 'Failed pull request checks' }, author: { kind: 'unknown' }, text: seed }] };
}

export async function runTriageFailedCheckFix(input: Readonly<{
    failure: TriageFailedPullRequestChecksV1;
    target: TriageFailedCheckFixTarget | null;
    execute: Execute;
    serverId?: string;
}>): Promise<TriageFailedCheckFixResult> {
    const seed = describeTriageFailedChecks(input.failure);
    if (input.target === null) return { kind: 'choiceNeeded', seed };
    const { sessionId, working } = input.target;
    const diagnostic: { reason?: string; startFailure?: string } = {};
    const forgeEvidence = buildTriageFailedCheckEvidence(seed);
    const outcome = await deliverSessionInputV1({
        execute: input.execute,
        sessionId,
        ...(input.serverId === undefined ? {} : { serverId: input.serverId }),
        idempotencyKey: triageFailedCheckFixKey(input.failure),
        buildInput: () => ({ kind: 'input', attachments: [], forgeEvidence, text: renderSessionInputContextPromptV1({
            transformedUserText: 'Fix these failed pull request checks.',
            forgeEvidence,
        }) }),
        onResult: (result) => {
            if ('code' in result && typeof result.code === 'string') diagnostic.reason = result.code;
            if ('startFailure' in result) diagnostic.startFailure = result.startFailure.kind;
        },
        onFailure: (failure) => { if (failure.errorCode !== null) diagnostic.reason = failure.errorCode; },
    }).catch(() => 'rejected' as const);
    const { reason, startFailure } = diagnostic;
    if (startFailure !== undefined) return { kind: 'failed', reason: startFailure, delivery: 'notStarted' };
    // The Home keeps one message per Session, head and set of checks. A conflict means these checks are already
    // there in other words, such as before their output had been read.
    if (outcome === 'accepted' || outcome === 'alreadyAccepted' || outcome === 'replied'
        || outcome === 'rejected' && reason === 'session_input_idempotency_conflict') {
        return { kind: working ? 'atWork' : 'sent' };
    }
    // Nothing was sent. The Session's computer isn't shared with this person: that refusal is thrown before any
    // sending, without a rejection of its own.
    if (outcome === 'rejected' || reason === 'session_machine_not_shared') {
        return { kind: 'choiceNeeded', seed, ...(reason === undefined ? {} : { reason }) };
    }
    return { kind: 'failed', reason: reason ?? (outcome === 'outcomeUnknown' ? 'outcome_unknown' : outcome), delivery: 'unknown' };
}
