import type { ReviewFindingRoundStatusV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import type { ReviewFindingScopeAttribution } from '@happier-dev/protocol/reviews/reviewFindingClassification';
import type { ReviewWorkflowHistoryResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import { isReviewCommentSuggestionDispositionV1, readReviewCommentSuggestionReasonV1, type ReviewCommentActorRefV1, type ReviewCommentV1, type ReviewFindingFixCheckV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { readReviewFindingDecisionV1 } from '@happier-dev/protocol/reviews/reviewTriageStatus';

import { normalizeAgentCatalogId, resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveAgentIdFromFlavor } from '@/agents/catalog/catalog';
import { t } from '@/text';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';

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
 * What the round's own double-check said of the findings it answered: how many it found true, of how many. Only the runs
 * the round recorded for its reviewers answer for it: a later round of the same Workflow, a check of a fix and an answer
 * that names no run say nothing here. `null` while no finding carries an answer of this round.
 */
export function countReviewDoubleCheck(comments: readonly Pick<ReviewCommentV1, 'dispositions' | 'dispositionNotes'>[],
    round: Readonly<{ reviewerOutcomes?: readonly Readonly<{ runId?: string }>[] }>): Readonly<{ verified: number; total: number }> | null {
    const roundRunIds = new Set(round.reviewerOutcomes?.flatMap(({ runId }) => runId ? [runId] : []));
    let verified = 0;
    let total = 0;
    for (const comment of comments) {
        const answers = Object.entries(comment.dispositionNotes ?? {}).flatMap(([key, note]) => note.by.kind === 'workflow'
            && note.by.executionRunId && roundRunIds.has(note.by.executionRunId) && isReviewCommentSuggestionDispositionV1(comment.dispositions[key]) ? [comment.dispositions[key]] : []);
        if (answers.length === 0) continue;
        total += 1;
        if (answers.every(answer => answer === 'suggest_fix')) verified += 1;
    }
    return total > 0 ? { verified, total } : null;
}

/** What one reviewer did in a round, by its findings: the ones it reported, and its answers as a checker. */
export type ReviewReviewerFindingCount = Readonly<{ found: ReadonlySet<string>; verified: number; answered: number }>;

/**
 * Each reviewer's findings in a round, counted from who reported each finding and whose run answered it. A finding two
 * reviewers reported is one finding that both found. `null` while a finding of the round doesn't say who reported it.
 */
export function countReviewReviewerFindings(
    comments: readonly Pick<ReviewCommentV1, 'id' | 'roundOrdinal' | 'parentCommentId' | 'appearances' | 'dispositions' | 'dispositionNotes'>[],
    round: Readonly<{ ordinal: number; reviewerOutcomes?: readonly Readonly<{ reviewerId: string; runId?: string }>[] }>,
): ReadonlyMap<string, ReviewReviewerFindingCount> | null {
    const reviewerByRun = new Map((round.reviewerOutcomes ?? []).flatMap(({ reviewerId, runId }) => runId ? [[runId, reviewerId] as const] : []));
    const counts = new Map<string, { found: Set<string>; verified: number; answered: number }>();
    const of = (reviewerId: string) => {
        const count = counts.get(reviewerId) ?? { found: new Set<string>(), verified: 0, answered: 0 };
        counts.set(reviewerId, count);
        return count;
    };
    for (const comment of comments) {
        if (comment.parentCommentId) continue;
        const reporters = (comment.appearances ?? []).filter(appearance => appearance.roundOrdinal === round.ordinal);
        if (reporters.length === 0 && comment.roundOrdinal === round.ordinal) return null;
        for (const { reviewerId } of reporters) of(reviewerId).found.add(comment.id);
        for (const [key, note] of Object.entries(comment.dispositionNotes ?? {})) {
            const answer = comment.dispositions[key];
            const checker = note.by.kind === 'workflow' && note.by.executionRunId ? reviewerByRun.get(note.by.executionRunId) : undefined;
            if (!checker || !isReviewCommentSuggestionDispositionV1(answer)) continue;
            of(checker).answered += 1;
            if (answer === 'suggest_fix') of(checker).verified += 1;
        }
    }
    return counts;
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
    fixCheck?: ReviewFindingFixCheckV1;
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
    if (input.fixCheck?.kind !== 'checked' && input.appearance === 'looks_addressed') facts.push(t('reviewWalkthrough.detail.notFoundInRound', { round: input.roundOrdinal }));
    if (input.fixCheck?.kind !== 'checked' && input.appearance === 'not_rechecked') facts.push(t('reviewWalkthrough.detail.notRecheckedInRound', { round: input.roundOrdinal }));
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

/** The name of an Agent or reviewer that acted on a finding; null when its Run or Agent isn't known. */
export function reviewFindingActorName(by: ReviewCommentActorRefV1, reviewers: ReadonlyMap<string, Readonly<{ name: string | null }>>): string | null {
    return by.kind === 'agent' ? resolveFindingAgentName(by.agentId)
        : by.kind === 'workflow' && by.executionRunId ? reviewers.get(by.executionRunId)?.name ?? null : null;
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
        const name = reviewFindingActorName(note.by, reviewers) ?? t('reviewWalkthrough.detail.unnamedVerifier');
        const time = formatShortRelativeTime(note.at);
        return [{
            key, reason: note.reason, category: readReviewCommentSuggestionReasonV1(comment, key), at: note.at, order: reviewer?.order ?? Number.MAX_SAFE_INTEGER,
            source: t(disposition === 'suggest_fix' ? 'reviewWalkthrough.detail.suggestsFix' : 'reviewWalkthrough.detail.suggestsIgnore', { name, time }),
        }];
    }).sort((a, b) => a.order - b.order || a.at - b.at);
}
