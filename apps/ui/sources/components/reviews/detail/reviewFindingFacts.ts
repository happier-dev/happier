import type { ReviewFindingRoundStatusV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import type { ReviewFindingScopeAttribution } from '@happier-dev/protocol/reviews/reviewFindingClassification';
import type { ReviewWorkflowHistoryResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { isReviewCommentSuggestionDispositionV1, readReviewCommentSuggestionReasonV1, type ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { readReviewFindingDecisionV1 } from '@happier-dev/protocol/reviews/reviewTriageStatus';

import { normalizeAgentCatalogId, resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveAgentIdFromFlavor } from '@/agents/catalog/catalog';
import { t } from '@/text';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';

type ReviewFindingFixCheck = { kind: 'checked' } | { kind: 'reopened'; reason: string };

export function reviewFindingFixCheck(
    comment: Pick<ReviewCommentV1, 'state' | 'transitions' | 'dispositions' | 'dispositionNotes' | 'extensions'> | undefined,
    implementationRunIds: readonly string[] | undefined,
): ReviewFindingFixCheck | undefined {
    if (!comment || !implementationRunIds?.length) return undefined;
    let transition: ReviewCommentV1['transitions'][number] | undefined;
    for (let index = comment.transitions.length - 1; index >= 0; index -= 1) {
        const change = comment.transitions[index];
        if (change && change.fromState !== change.toState) {
            transition = change;
            break;
        }
    }
    if (!transition) return undefined;
    const by = transition.transitionedBy;
    if (comment.state === 'open' && transition.fromState === 'resolved' && transition.toState === 'open'
        && transition.reason && by.kind === 'workflow' && implementationRunIds.includes(by.runId)) {
        return { kind: 'reopened', reason: transition.reason };
    }
    if (comment.state === 'resolved' && transition.toState === 'resolved'
        && Object.entries(comment.dispositionNotes ?? {}).some(([key, note]) => note.by.kind === 'workflow'
            && implementationRunIds.includes(note.by.runId) && note.at > transition.transitionedAt
            && comment.dispositions[key] === 'suggest_ignore'
            && readReviewCommentSuggestionReasonV1(comment, key)?.kind === 'already_fixed')) {
        return { kind: 'checked' };
    }
    return undefined;
}

export type ReviewFindingCheckerVerdict = 'fix' | 'ignore' | 'differs';

export function reviewFindingCheckerVerdict(comment: Pick<ReviewCommentV1, 'dispositions' | 'dispositionNotes'> | undefined): ReviewFindingCheckerVerdict | undefined {
    if (!comment) return undefined;
    let latest: NonNullable<ReviewCommentV1['dispositionNotes']>[string] | undefined;
    for (const [key, note] of Object.entries(comment.dispositionNotes ?? {})) {
        if (!isReviewCommentSuggestionDispositionV1(comment.dispositions[key])) continue;
        if (!latest || note.at > latest.at) latest = note;
    }
    const workflowRunId = latest?.by.kind === 'workflow' ? latest.by.runId : undefined;
    let verdict: 'fix' | 'ignore' | undefined;
    for (const [key, disposition] of Object.entries(comment.dispositions)) {
        if (!isReviewCommentSuggestionDispositionV1(disposition)) continue;
        if (workflowRunId) {
            const by = comment.dispositionNotes?.[key]?.by;
            if (by?.kind !== 'workflow' || by.runId !== workflowRunId) continue;
        }
        const next = disposition === 'suggest_fix' ? 'fix' : 'ignore';
        if (verdict && verdict !== next) return 'differs';
        verdict = next;
    }
    return verdict;
}

/**
 * A finding's standing in the opened round and where it came from, as the row's meta words (lab
 * `detail-round2`): New in round N, Still there, Not found in round N, and whether its lines are ones these
 * changes touched. That says nothing about what caused it: a change can break a line it leaves alone. The facts are the round owner's and the captured-scope owner's; unknown stays unsaid.
 */
export function reviewFindingFacts(input: Readonly<{
    appearance: ReviewFindingRoundStatusV1 | null | undefined;
    /** The opened round's reviewer found it again in other words, which are in its conversation. */
    reworded?: boolean;
    /** The opened round's reviewer found it again after an Agent had fixed it, so it is open work once more. */
    reopened?: boolean;
    fixCheck?: ReviewFindingFixCheck;
    scopeAttribution: ReviewFindingScopeAttribution | undefined;
    /** The list also holds a finding on untouched lines; only then does one on touched lines need the word. */
    besidePreExisting?: boolean;
    roundOrdinal: number;
    checkerVerdict?: ReviewFindingCheckerVerdict;
}>): string[] {
    const facts: string[] = [];
    if (input.appearance === 'new' && input.roundOrdinal > 1) facts.push(t('reviewWalkthrough.detail.newInRound', { round: input.roundOrdinal }));
    if (input.fixCheck?.kind === 'reopened') facts.push(t('reviewWalkthrough.detail.stillThere'), input.fixCheck.reason);
    else if (input.appearance === 'still_there') facts.push(t(input.reopened ? 'reviewWalkthrough.detail.findingFoundAgain'
        : input.reworded ? 'reviewWalkthrough.detail.stillThereReworded' : 'reviewWalkthrough.detail.stillThere'));
    if (input.appearance === 'looks_addressed') facts.push(t('reviewWalkthrough.detail.notFoundInRound', { round: input.roundOrdinal }));
    if (input.appearance === 'not_rechecked') facts.push(t('reviewWalkthrough.detail.notRecheckedInRound', { round: input.roundOrdinal }));
    if (input.scopeAttribution === 'pre_existing') facts.push(t('reviewWalkthrough.detail.preExisting'));
    if (input.scopeAttribution === 'in_selected_changes' && input.besidePreExisting) facts.push(t('reviewWalkthrough.detail.causedByChanges'));
    if (input.checkerVerdict) facts.push(t(`reviewWalkthrough.detail.checkerVerdict.${input.checkerVerdict}`));
    return facts;
}

type ReviewHistoryItem = ReviewWorkflowHistoryResponseV1['items'][number];

/** One Hunt finding across runs, from the history owner's counts only (lab `hunts-running`: "also in 4 earlier runs"). */
export function reviewHistoryFacts(item: Pick<ReviewHistoryItem,
    'priorRunCount' | 'openReviewCount' | 'newSincePrevious' | 'inCurrentReview' | 'inPreviousReview'>): string[] {
    const facts: string[] = [];
    if (item.newSincePrevious === true) facts.push(t('reviewWalkthrough.detail.historyNewSincePrevious'));
    if (item.priorRunCount > 0) facts.push(t('reviewWalkthrough.detail.historyEarlierRuns', { count: item.priorRunCount }));
    if (item.openReviewCount > 0) facts.push(t('reviewWalkthrough.detail.historyOpenElsewhere', { count: item.openReviewCount }));
    // History records sightings. Coverage belongs to the individual review round.
    return facts;
}

function resolveFindingAgentName(agentId: string): string | null {
    const canonical = resolveAgentIdFromFlavor(normalizeAgentCatalogId(agentId));
    return canonical ? resolveAgentCatalogTitle(canonical) : null;
}

/**
 * Who made a finding's current decision and when (lab detail-finding-vB "by you, 4m ago"), from the latest transition
 * that set a decision. A person other than the viewer reads by time alone; an agent (the verifier) by its Agent's name.
 */
export function reviewFindingDecidedNote(comment: Pick<ReviewCommentV1, 'transitions'>, viewerAccountId: string | null): string | null {
    const decided = [...comment.transitions].reverse().find(transition => transition.reviewTriageStatus !== undefined);
    // Only a transition the decision owner reads as a decision says who decided (needs refinement does not).
    if (!decided || readReviewFindingDecisionV1(decided.reviewTriageStatus) === 'undecided') return null;
    const time = formatShortRelativeTime(decided.transitionedAt);
    const by = decided.transitionedBy;
    if (by.kind === 'user' && by.userId === viewerAccountId) return t('reviewWalkthrough.detail.decidedByYou', { time });
    const name = by.kind === 'agent' ? resolveFindingAgentName(by.agentId) : null;
    return name ? t('reviewWalkthrough.detail.decidedBy', { name, time })
        : t('reviewWalkthrough.detail.decidedAt', { time });
}

/** A saved suggestion is advice beside triage. The admitted actor supplies credit, even when its label is missing. */
export function reviewFindingSuggestions(
    comment: Pick<ReviewCommentV1, 'dispositions' | 'dispositionNotes' | 'extensions'> | undefined,
    reviewers: ReadonlyMap<string, Readonly<{ name: string | null; order: number }>>,
): readonly Readonly<{ key: string; source: string; reason: string; category: ReturnType<typeof readReviewCommentSuggestionReasonV1> }>[] {
    if (!comment?.dispositionNotes) return [];
    return Object.entries(comment.dispositionNotes).flatMap(([key, note]) => {
        const disposition = comment.dispositions[key];
        if (!isReviewCommentSuggestionDispositionV1(disposition)) return [];
        const reviewer = note.by.kind === 'workflow' && note.by.executionRunId
            ? reviewers.get(note.by.executionRunId) : undefined;
        const agentName = note.by.kind === 'agent' ? resolveFindingAgentName(note.by.agentId) : null;
        const name = agentName ?? reviewer?.name ?? t('reviewWalkthrough.detail.unnamedVerifier');
        const time = formatShortRelativeTime(note.at);
        return [{
            key, reason: note.reason, category: readReviewCommentSuggestionReasonV1(comment, key), at: note.at, order: reviewer?.order ?? Number.MAX_SAFE_INTEGER,
            source: t(disposition === 'suggest_fix' ? 'reviewWalkthrough.detail.suggestsFix' : 'reviewWalkthrough.detail.suggestsIgnore', { name, time }),
        }];
    }).sort((a, b) => a.order - b.order || a.at - b.at);
}
