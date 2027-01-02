import type { ActionExecutionOptions, PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk/protocol';
import { deliverSessionInputV1, type SessionInputForgeEvidenceV1 } from '@happier-dev/plugin-sdk/sessions';
import type { TriageFailedPullRequestChecksV1, TriagePullRequestCommentFixV1 } from '@happier-dev/triage-sources/ui';

import type { PluginTranslate } from '@happier-dev/plugin-ui/actionSettlement';
import { readTriageFailedCheckInstructionV1 } from './actionResolution.js';

export type TriageFailedCheckFixTarget = Readonly<{
    sessionId: string;
    working: boolean;
    agentLabel?: string;
    /** The catalog's id of that agent, for its mark. */
    agentId?: string;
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

export function buildTriageFailedCheckEvidence(seed: string, text?: PluginTranslate): SessionInputForgeEvidenceV1 {
    const fallback = 'Failed pull request checks';
    const label = text?.('plugins.triage.session.instructions.failedChecksLabel', fallback) ?? fallback;
    return { v: 1, items: [{ source: { kind: 'pullRequest', label }, author: { kind: 'unknown' }, text: seed }] };
}

/** The comments a person chose, each with its place, for the one message that asks for their fix. */
export function buildTriageCommentFixEvidence(fix: TriagePullRequestCommentFixV1, text?: PluginTranslate): SessionInputForgeEvidenceV1 {
    const repository = fix.repositoryLabel ?? fix.repository;
    const fallback = `Comment on pull request #${fix.pullRequestNumber} in ${repository}`;
    const label = text?.('plugins.triage.session.instructions.commentLabel', fallback, { number: fix.pullRequestNumber, repository }) ?? fallback;
    return { v: 1, items: fix.comments.map((comment) => ({
        source: { kind: 'pullRequest', label,
            ...(comment.link === undefined ? {} : { url: comment.link }) },
        author: { kind: comment.authorIsBot ? 'bot' : comment.author === undefined ? 'unknown' : 'person',
            ...(comment.author === undefined ? {} : { label: comment.author }) },
        text: [comment.path === undefined ? null : `${comment.path}${comment.line === undefined ? '' : `:${comment.line}`}`,
            `Head: ${fix.head}`, `Comment ${comment.id}`, '', comment.text].filter(line => line !== null).join('\n'),
    })) };
}

/** One message to the Session behind the pull request. The same comments with the same words arrive once. */
export function runTriageCommentFix(input: Readonly<{
    fix: TriagePullRequestCommentFixV1;
    text?: PluginTranslate;
    target: TriageFailedCheckFixTarget | null;
    execute: Execute;
    serverId?: string;
}>): Promise<TriageFailedCheckFixResult> {
    const { fix } = input;
    return deliverTriagePullRequestFix({ ...input, seed: fix.words, instruction: fix.words, forgeEvidence: buildTriageCommentFixEvidence(fix, input.text),
        idempotencyKey: triageCommentFixKey(fix) });
}

export function triageCommentFixKey(fix: TriagePullRequestCommentFixV1): string {
    return `triage.pr-comments:${computeSha256HexDigest(JSON.stringify([fix.repository, fix.pullRequestNumber, fix.head,
        fix.comments.map(comment => comment.id).sort(), fix.words]))}`;
}

export function runTriageFailedCheckFix(input: Readonly<{
    failure: TriageFailedPullRequestChecksV1;
    text?: PluginTranslate;
    target: TriageFailedCheckFixTarget | null;
    execute: Execute;
    serverId?: string;
}>): Promise<TriageFailedCheckFixResult> {
    const seed = describeTriageFailedChecks(input.failure);
    return deliverTriagePullRequestFix({ ...input, seed, instruction: readTriageFailedCheckInstructionV1(input.text),
        forgeEvidence: buildTriageFailedCheckEvidence(seed, input.text), idempotencyKey: triageFailedCheckFixKey(input.failure) });
}

async function deliverTriagePullRequestFix(input: Readonly<{
    seed: string;
    instruction: string;
    forgeEvidence: SessionInputForgeEvidenceV1;
    idempotencyKey: string;
    target: TriageFailedCheckFixTarget | null;
    execute: Execute;
    serverId?: string;
}>): Promise<TriageFailedCheckFixResult> {
    const { forgeEvidence, seed } = input;
    if (input.target === null) return { kind: 'choiceNeeded', seed };
    const { sessionId, working } = input.target;
    const diagnostic: { reason?: string; startFailure?: string } = {};
    const outcome = await deliverSessionInputV1({
        execute: input.execute,
        sessionId,
        ...(input.serverId === undefined ? {} : { serverId: input.serverId }),
        idempotencyKey: input.idempotencyKey,
        buildInput: () => ({ kind: 'input', attachments: [], forgeEvidence, text: input.instruction }),
        onResult: (result) => {
            if ('code' in result && typeof result.code === 'string') diagnostic.reason = result.code;
            if ('startFailure' in result) diagnostic.startFailure = result.startFailure.kind;
        },
        onFailure: (failure) => { if (failure.errorCode !== null) diagnostic.reason = failure.errorCode; },
    }).catch(() => 'rejected' as const);
    const { reason, startFailure } = diagnostic;
    if (startFailure !== undefined) return { kind: 'failed', reason: startFailure, delivery: 'notStarted' };
    // The Home keeps one message per Session and key. A conflict means these checks or comments are already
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
