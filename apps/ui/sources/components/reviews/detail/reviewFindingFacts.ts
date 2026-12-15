import type { ReviewFindingRoundStatusV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import type { ReviewFindingScopeAttribution } from '@happier-dev/protocol/reviews/reviewFindingClassification';
import type { ReviewWorkflowHistoryResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';

import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { readReviewFindingDecisionV1 } from '@happier-dev/protocol/reviews/reviewTriageStatus';

import { normalizeAgentCatalogId, resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveAgentIdFromFlavor } from '@/agents/catalog/catalog';
import { t } from '@/text';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';

/**
 * A finding's standing in the opened round and where it came from, as the row's meta words (lab
 * `detail-round2`): New in round N, Still there, Not found in round N, and Was there before these
 * changes. The facts are the round owner's and the captured-scope owner's; unknown stays unsaid.
 */
export function reviewFindingFacts(input: Readonly<{
    appearance: ReviewFindingRoundStatusV1 | null | undefined;
    scopeAttribution: ReviewFindingScopeAttribution | undefined;
    roundOrdinal: number;
}>): string[] {
    const facts: string[] = [];
    if (input.appearance === 'new' && input.roundOrdinal > 1) facts.push(t('reviewWalkthrough.detail.newInRound', { round: input.roundOrdinal }));
    if (input.appearance === 'still_there') facts.push(t('reviewWalkthrough.detail.stillThere'));
    if (input.appearance === 'looks_addressed') facts.push(t('reviewWalkthrough.detail.notFoundInRound', { round: input.roundOrdinal }));
    if (input.appearance === 'not_rechecked') facts.push(t('reviewWalkthrough.detail.notRecheckedInRound', { round: input.roundOrdinal }));
    if (input.scopeAttribution === 'pre_existing') facts.push(t('reviewWalkthrough.detail.preExisting'));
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
    if (item.inPreviousReview && !item.inCurrentReview) facts.push(t('reviewWalkthrough.detail.historyNotFoundThisTime'));
    return facts;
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
    const agentId = by.kind === 'agent' ? resolveAgentIdFromFlavor(normalizeAgentCatalogId(by.agentId)) : null;
    return agentId ? t('reviewWalkthrough.detail.decidedBy', { name: resolveAgentCatalogTitle(agentId), time })
        : t('reviewWalkthrough.detail.decidedAt', { time });
}
