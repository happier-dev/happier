import { isReviewUiFileV1, listUnreviewedSessionChangedFilesV1 } from '@happier-dev/protocol/reviews/reviewSessionCoverageV1';
import type { SessionChangeSetFile } from '@happier-dev/protocol/sessions/changes/types';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';

type CoverageFile = Pick<SessionChangeSetFile, 'filePath' | 'turns'>;
type CoverageInput = Parameters<typeof listUnreviewedSessionChangedFilesV1<CoverageFile>>[0];

/** Only accepted changed-files facts from a completed latest turn demand a suggestion. */
export function isSessionReviewSuggestionTurn(turn: SessionTurnV1 | null | undefined): turn is SessionTurnV1 {
    return turn?.status === 'completed' && turn.automationLifecycleFacts?.changedFiles === true;
}

/**
 * The session-finished suggestion (lab `session-finished`, OQ1): "N changed files haven't been reviewed", shown while
 * the agent is idle after a completed turn that changed files, there are unreviewed changes, and no review habit is on. The
 * total and UI file counts share the coverage owner's unreviewed files. The Try it offer also needs one of those UI
 * files to have changed in the latest turn.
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
}>): Readonly<{
    unreviewedCount: number;
    unreviewedUiCount: number;
    latestTurnHasUnreviewedUiChanges: boolean;
}> | null {
    if (input.thinking || input.habitOn || !input.changeSet || !input.reviews) return null;
    const latestTurn = input.turns?.find(turn => turn.turnId === input.latestTurnId);
    if (!isSessionReviewSuggestionTurn(latestTurn)) return null;
    const unreviewedFiles = listUnreviewedSessionChangedFilesV1({
        sessionId: input.sessionId, changeSet: input.changeSet, reviews: input.reviews,
    });
    const unreviewedCount = unreviewedFiles.length;
    if (unreviewedCount === 0) return null;

    let unreviewedUiCount = 0;
    let latestTurnHasUnreviewedUiChanges = false;
    for (const file of unreviewedFiles) {
        if (!isReviewUiFileV1(file.filePath)) continue;
        unreviewedUiCount += 1;
        latestTurnHasUnreviewedUiChanges ||= file.turns.includes(latestTurn.turnId);
    }
    return { unreviewedCount, unreviewedUiCount, latestTurnHasUnreviewedUiChanges };
}
