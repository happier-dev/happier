import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { SessionSpawnNewActionAuthoringInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type { AgentExecutionTargetV1 } from '@happier-dev/protocol/agents/executionTargetV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { projectReviewFindingRoundStatusV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import type { PluginUiNewSessionSeedV1 } from '@happier-dev/protocol/plugins/ui';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { SessionCreationKeyV1Schema, type SessionCreationKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { SessionRecordRefV1 } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { executeWithInPlaceApprovalReview } from '@/components/approvals/executeWithInPlaceApprovalReview';
import { preserveCreatedSessionDraftAfterUnacceptedFirstTurn } from '@/components/sessions/new/modules/newSessionDraftLifecycle';
import { confirmNewSessionFirstTurn, getFirstTurnRefusalLabelKey } from '@/components/sessions/new/navigation/presentCreatedNewSession';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createUiSessionSpawnUserAttemptId } from '@/sync/domains/session/spawn/spawnSessionNonce';
import { resolveSessionRecordAssociationKey } from '@/sync/domains/session/listing/recordHistory';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readSessionSpawnNewFailure, resolveSessionSpawnNewActionFailureMessage,
    resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { executeSessionSpawnNewAction } from '@/sync/ops/actions/sessionSpawnNewAction';
import { t } from '@/text';
import { describeReviewTaskRefusal } from '../finding/reviewFindingsError';

/** What whoever goes on starts from: the saved Review, checks and open findings, and where the code is. */
export type ReviewHandover = Readonly<{
    seed: Pick<PluginUiNewSessionSeedV1, 'placement' | 'checkoutIntent'> & Readonly<{ prompt: string }>;
    originalRequest?: string;
    openTitles: readonly string[];
    /** The reviewed branch, where one was reviewed; otherwise the reviewed folder. */
    branch: string | null;
}>;

/** The Session that goes on after a round is recorded with it at its birth, so the Review can say who has it. */
export function reviewHandoverRecord(reviewId: string, roundOrdinal: number): SessionRecordRefV1 {
    return { kind: 'reviewHandover', id: `${reviewId}:${roundOrdinal}` };
}

/** In how many rounds this Agent finished its review of the change. */
export function countRoundsReviewedBy(agentId: string, rounds: ReviewArtifactV1['rounds']): number {
    return rounds.filter(round => round.reviewerIds.some(reviewerId => {
        const outcome = round.reviewerOutcomes?.find(candidate => candidate.reviewerId === reviewerId);
        const reviewer = outcome?.agentId ?? round.reviewerAgentIds?.[reviewerId];
        return reviewer !== undefined && (outcome ? outcome.outcome === 'completed' : round.state === 'completed')
            && areSameAgentRoutingIdentity(reviewer, agentId);
    })).length;
}

const ROUND_RESULT_WORDS = [['still_there', 'found again'], ['looks_addressed', 'no longer found'], ['new', 'new']] as const;

/** Who marked it fixed, where the record names an Agent or a person; a Workflow or plugin has no name to give. */
function readFixerName(actor: ReviewCommentV1['transitions'][number]['transitionedBy']): string | null {
    return actor.kind === 'agent' || actor.kind === 'executionRun' ? resolveAgentCatalogTitle(actor.agentId)
        : actor.kind === 'user' ? 'a person' : null;
}

/**
 * What each earlier round's fixes were, and what the next round then said, from the findings' own records only.
 * A round nobody recorded a fix after, or that rechecked nothing, says nothing.
 */
export function describeReviewFixesSoFar(reviewId: string, rounds: ReviewArtifactV1['rounds'],
    findings: readonly Readonly<{ finding: Readonly<{ title: string }>; comment: ReviewCommentV1 }>[]): string | null {
    const lines = rounds.flatMap((round, index) => {
        const statusIn = (comment: ReviewCommentV1, at: typeof round) =>
            projectReviewFindingRoundStatusV1(comment, { ...at, reviewId, roundOrdinal: at.ordinal }, rounds);
        const previous = rounds[index - 1];
        const said = !previous ? [] : ROUND_RESULT_WORDS.flatMap(([status, words]) => {
            const titles = findings.filter(({ comment }) => statusIn(comment, round) === status
                // Gone is said once, by the round that first missed it.
                && (status !== 'looks_addressed' || statusIn(comment, previous) !== status)).map(({ finding }) => finding.title);
            return titles.length ? [`${words}: ${titles.join('; ')}`] : [];
        });
        // One fix can settle several findings at once, with the same commit and words.
        const fixes: { who: string; how: string; titles: string[] }[] = [];
        const until = rounds[index + 1]?.startedAt ?? Infinity;
        for (const { finding, comment } of findings) for (const change of comment.transitions) {
            if (change.toState !== 'resolved' || !change.fromState || change.fromState === 'resolved'
                || change.transitionedAt < round.startedAt || change.transitionedAt >= until) continue;
            const name = readFixerName(change.transitionedBy);
            const who = name ? `${name} marked as fixed` : 'marked as fixed';
            const commit = change.evidence?.flatMap(item => item.kind === 'commit' ? [item.sha] : []).at(-1);
            const how = `${commit ? ` (commit ${commit})` : ''}${change.reason ? `. ${change.reason}` : ''}`;
            const same = fixes.find(fix => fix.who === who && fix.how === how);
            if (same) same.titles.push(finding.title);
            else fixes.push({ who, how, titles: [finding.title] });
        }
        return [
            ...(said.length ? [`- Round ${round.ordinal}, ${said.join(', ')}`] : []),
            ...fixes.map(fix => `- After round ${round.ordinal}, ${fix.who}: ${fix.titles.join('; ')}${fix.how}`),
        ];
    });
    return lines.length ? `Tried so far:\n${lines.join('\n')}` : null;
}

type Place = Extract<NonNullable<PluginUiNewSessionSeedV1['placement']>, { kind: 'exactTarget' }> & Readonly<{ directory: string }>;

/** The reviewed folder on its computer, when the person can start there. */
export function readHandoverPlace(handover: ReviewHandover): Place | null {
    const { placement } = handover.seed;
    return placement?.kind === 'exactTarget' && placement.directory ? { ...placement, directory: placement.directory } : null;
}

/** Mounted Review state for a Start with an unconfirmed outcome. */
export type ReviewHandoverAttempt = Readonly<{
    recordAddress: string;
    work: string;
    creationKey: SessionCreationKeyV1;
    place: Place;
    agentTarget: AgentExecutionTargetV1;
    text: string;
    sessionId?: string;
    settled?: true;
}>;

export type ReviewHandoverStart =
    | Readonly<{ kind: 'given' }>
    /** The Session is there, but its message isn't: the message waits in its composer. */
    | Readonly<{ kind: 'messageWaits'; sessionId: string; reason: string }>
    | Readonly<{ kind: 'dismissed' }>
    | Readonly<{ kind: 'associationRefused'; cause: unknown }>
    | Readonly<{ kind: 'machineOffline'; code: 'machine_offline' }>
    /** `settled`: the failure gives a definite result for this start. */
    | Readonly<{ kind: 'failed'; reason: string; settled: boolean; sessionId?: string }>;

/** `settled`: refused for good. Nothing of it is tried again; the Session it made can still be opened. */
export type ReviewStartAttempt = Readonly<{ creationKey: SessionCreationKeyV1; sessionId?: string; settled?: true }>;

export function newReviewStartAttempt(): ReviewStartAttempt {
    return { creationKey: SessionCreationKeyV1Schema.parse(createUiSessionSpawnUserAttemptId()) };
}

export function settleReviewStartAttempt<T extends ReviewStartAttempt>(submitted: T, previous: T | null,
    outcome: ReviewHandoverStart, linked: boolean): T | null {
    if (outcome.kind === 'associationRefused' || outcome.kind === 'dismissed' || (linked && outcome.kind === 'machineOffline')) return previous;
    if (outcome.kind !== 'failed') return null;
    if (outcome.settled && linked && outcome.sessionId) return { ...submitted, sessionId: outcome.sessionId, settled: true };
    if (outcome.settled && (!linked || !previous)) return null;
    return outcome.sessionId ? { ...submitted, sessionId: outcome.sessionId } : submitted;
}

export function readReviewStartFailure(failure: Readonly<{ details?: unknown; effectAttempted?: boolean }> | null, linked: boolean) {
    const details = readRecord(failure?.details);
    return {
        sessionId: typeof details.reviewHandoverSessionId === 'string' ? details.reviewHandoverSessionId : undefined,
        settled: details.retryReviewHandover === false || (linked && failure?.effectAttempted === false),
    };
}

/** Starts the Session that goes on, with the message and all that was tried. */
export async function startReviewHandover(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    record: SessionRecordRefV1;
    place: Place;
    agentTarget: AgentExecutionTargetV1;
    text: string;
    creationKey: SessionCreationKeyV1;
    reviewHandover?: SessionSpawnNewActionAuthoringInputV2['reviewHandover'];
}>): Promise<ReviewHandoverStart> {
    const { scope } = input.lifetime;
    let recordAssociationKey: Awaited<ReturnType<typeof resolveSessionRecordAssociationKey>>;
    try {
        recordAssociationKey = await resolveSessionRecordAssociationKey({ scope, record: input.record });
    } catch (cause) {
        return { kind: 'associationRefused', cause };
    }
    let dismissed = false;
    try {
        const result = await executeWithInPlaceApprovalReview({
            actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
            onDismissed: () => { dismissed = true; },
            execute: (executor, signal) => executeSessionSpawnNewAction({
                creationKey: input.creationKey, recordAssociationKey, agentTarget: input.agentTarget,
                executionTarget: { serverId: input.place.serverId, machineId: input.place.machineId },
                directory: { kind: 'path', path: input.place.directory },
                initialInput: { text: input.text },
                ...(input.reviewHandover ? { reviewHandover: input.reviewHandover } : {}),
            }, { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId, actionRequestId: input.creationKey, signal }, executor),
        });
        if (dismissed) return { kind: 'dismissed' };
        const refusal = readSessionSpawnNewFailure(result);
        if (refusal?.code === 'machine_offline') return { kind: 'machineOffline', code: refusal.code };
        if (!result.ok) {
            const { sessionId, settled } = readReviewStartFailure(result, Boolean(input.reviewHandover));
            return { kind: 'failed',
                reason: input.reviewHandover
                    ? describeReviewTaskRefusal(result.errorCode) ?? resolveActionExecutionFailureMessage(result, t('common.requestFailed')) ?? t('common.requestFailed')
                    : resolveSessionSpawnNewActionFailureMessage(result),
                settled: settled || refusal !== null, sessionId };
        }
        const spawn = result.result;
        if (spawn.type !== 'success') return { kind: 'failed', reason: resolveSessionSpawnNewResultFailureMessage(spawn), settled: spawn.type !== 'pending' };
        const message = await confirmNewSessionFirstTurn({ sessionId: spawn.sessionId, authorScope: scope, text: input.text }, spawn.initialInput);
        if (message.status === 'accepted' || message.status === 'alreadyAccepted') return { kind: 'given' };
        if (input.reviewHandover) return { kind: 'failed',
            reason: t(getFirstTurnRefusalLabelKey(message) ?? 'newSession.initialInputNotConfirmed'), settled: false, sessionId: spawn.sessionId };
        preserveCreatedSessionDraftAfterUnacceptedFirstTurn({ scope, sessionId: spawn.sessionId, draftText: input.text });
        return { kind: 'messageWaits', sessionId: spawn.sessionId, reason: t(getFirstTurnRefusalLabelKey(message) ?? 'newSession.initialInputNotConfirmed') };
    } catch (error) {
        if (dismissed) return { kind: 'dismissed' };
        return { kind: 'failed', reason: resolveActionExecutionFailureMessage(error, t('common.requestFailed')) ?? t('common.requestFailed'), settled: false };
    }
}
