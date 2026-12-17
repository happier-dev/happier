import { listUnreviewedSessionChangedFilesV1 } from '@happier-dev/protocol/reviews/reviewSessionCoverageV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

type CoverageInput = Parameters<typeof listUnreviewedSessionChangedFilesV1>[0];

/** Only accepted changed-files facts from a completed latest turn demand a suggestion. */
export function isSessionReviewSuggestionTurn(turn: SessionTurnV1 | null | undefined): turn is SessionTurnV1 {
    return turn?.status === 'completed' && turn.automationLifecycleFacts?.changedFiles === true;
}

/**
 * The session-finished suggestion (lab `session-finished`, OQ1): "N changed files haven't been reviewed", shown while
 * the agent is idle after a completed turn that changed files, there are unreviewed changes, and no review habit is on. The
 * count is the coverage owner's (`listUnreviewedSessionChangedFilesV1`); this only decides whether to say it.
 */
export function resolveSessionReviewSuggestion(input: Readonly<{
    sessionId: string;
    thinking: boolean;
    habitOn: boolean;
    latestTurnId: string | null;
    /** Accepted turn facts; legacy or not-yet-hydrated turns remain unknown. */
    turns: readonly SessionTurnV1[] | null;
    /** Null until the Session's changes are derived. */
    changeSet: CoverageInput['changeSet'] | null;
    /** Null until the Session's Reviews are read. */
    reviews: CoverageInput['reviews'] | null;
}>): Readonly<{ unreviewedCount: number }> | null {
    if (input.thinking || input.habitOn || !input.changeSet || !input.reviews) return null;
    const latestTurn = input.turns?.find(turn => turn.turnId === input.latestTurnId);
    if (!isSessionReviewSuggestionTurn(latestTurn)) return null;
    const unreviewedCount = listUnreviewedSessionChangedFilesV1({
        sessionId: input.sessionId, changeSet: input.changeSet, reviews: input.reviews,
    }).length;
    return unreviewedCount > 0 ? { unreviewedCount } : null;
}
