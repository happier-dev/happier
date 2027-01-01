import { projectReviewFindingRoundStatusV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewArtifactBodyV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import type { ReviewFindingDecision } from '@/components/sessions/reviews/findings/ReviewFindingRow';

/** One finding across the rounds: where it was first reported, and where it is gone or how it stands in the last one. */
export type ReviewRoundThread = Readonly<{
  rowId: string; title: string; from: number;
  state: Readonly<{ kind: 'gone'; round: number }> | Readonly<{ kind: 'fixed' | 'left' | 'later' | 'new' | 'open' | 'fixing' }>;
}>;

export function projectReviewRoundThreads(input: Readonly<{
  reviewId: string;
  rounds: readonly Pick<ReviewArtifactBodyV1['rounds'][number], 'ordinal' | 'state' | 'reviewerIds' | 'comparisonCapture' | 'reviewerEngineIds' | 'reviewerAgentIds'>[];
  rows: readonly Readonly<{ rowId: string; finding: Readonly<{ title: string }>; decision: ReviewFindingDecision | 'undecided'; fixed?: boolean; foundAgain?: boolean }>[];
  commentById: ReadonlyMap<string, ReviewCommentV1>;
  /** The next round's fix is being made; it takes the accepted findings that are still open. */
  fixing?: boolean;
}>): readonly ReviewRoundThread[] {
  const last = input.rounds.at(-1)?.ordinal ?? 1;
  return input.rows.map((row): ReviewRoundThread => {
    const comment = input.commentById.get(row.rowId);
    const seen = comment?.appearances?.map(appearance => appearance.roundOrdinal) ?? [];
    const from = seen.length > 0 ? Math.min(...seen) : comment?.roundOrdinal ?? last;
    const lastSeen = seen.length > 0 ? Math.max(...seen) : from;
    // The first later round that looked for it and didn't report it again.
    const gone = comment && input.rounds.find(round => round.ordinal > lastSeen
      && projectReviewFindingRoundStatusV1(comment, { ...round, reviewId: input.reviewId, roundOrdinal: round.ordinal }, input.rounds) === 'looks_addressed');
    return { rowId: row.rowId, title: row.finding.title, from,
      state: gone ? { kind: 'gone', round: gone.ordinal } : row.fixed && !row.foundAgain ? { kind: 'fixed' }
        : row.decision === 'reject' ? { kind: 'left' } : row.decision === 'defer' ? { kind: 'later' }
          : input.fixing && row.decision === 'accept' ? { kind: 'fixing' }
          : from === last && last > 1 ? { kind: 'new' } : { kind: 'open' } };
  }).sort((a, b) => a.from - b.from);
}
