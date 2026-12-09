import { resolveEffectiveReviewFindingFollowUps, type EffectiveReviewFindings } from '@happier-dev/protocol/reviews/resolveEffectiveReviewFindings';
import type { ExecutionRunStructuredRunRef } from '@happier-dev/protocol/messages/structured/executionRunStructuredRunRef';
import type { ReviewFinding } from '@happier-dev/protocol/reviews/ReviewFinding';
import type { ReviewQuestion } from '@happier-dev/protocol/reviews/ReviewQuestion';
import type { Message } from '@happier-dev/session-core/messages';
import { readReviewFollowUp, type ReviewFollowUpEntry } from '@/sync/store/reviewFollowUps';

export type { EffectiveReviewFindings, ReviewFindingThreadEntry } from '@happier-dev/protocol/reviews/resolveEffectiveReviewFindings';

/** Transcript adapter; host and UI share the same effective finding/thread decision owner. */
export function resolveEffectiveReviewFindings(params: Readonly<{
    runRef: ExecutionRunStructuredRunRef;
    initialFindings: readonly ReviewFinding[];
    initialQuestions?: readonly ReviewQuestion[];
}> & (Readonly<{ followUps: readonly ReviewFollowUpEntry[] }> | Readonly<{ messages: readonly Message[] }>)): EffectiveReviewFindings {
    const followUps = 'followUps' in params
        ? params.followUps.map(entry => entry.followUp)
        : params.messages.flatMap(message => {
            const followUp = readReviewFollowUp(message.meta);
            return followUp ? [followUp] : [];
        });
    return resolveEffectiveReviewFindingFollowUps({ ...params, followUps });
}
