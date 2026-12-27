import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';

import { normalizeAgentCatalogId } from '@/agents/backendCatalog/agentCatalogProjection';

type ChangesRound = Readonly<{
  roundOrdinal: number;
  reviewerEngineIds?: Readonly<Record<string, string>>;
  /** An Agent reviewer has no engine entry; its Agent is the engine its findings name. */
  reviewerAgentIds?: Readonly<Record<string, string>>;
}>;

export function reviewChangesCommentEngineIds(comment: ReviewCommentV1, round: ChangesRound): readonly string[] {
  const engines = new Set<string>();
  if (comment.roundOrdinal === round.roundOrdinal && comment.engineId) engines.add(comment.engineId);
  for (const appearance of comment.appearances ?? []) {
    if (appearance.roundOrdinal !== round.roundOrdinal) continue;
    const agentId = round.reviewerAgentIds?.[appearance.reviewerId];
    const engine = round.reviewerEngineIds?.[appearance.reviewerId] ?? (agentId && normalizeAgentCatalogId(agentId));
    if (engine) engines.add(engine);
  }
  return [...engines];
}

/** The hosted Files, Walkthrough and sealed excerpts share the opened round's comment projection. */
export function filterReviewChangesComments(comments: readonly ReviewCommentV1[], selection: ChangesRound & Readonly<{
  reviewerId: string | null;
}>): readonly ReviewCommentV1[] {
  const { reviewerId, roundOrdinal } = selection;
  return comments.filter(comment => reviewerId === null
    ? comment.roundOrdinal === roundOrdinal
      || comment.appearances?.some(appearance => appearance.roundOrdinal === roundOrdinal)
    : reviewChangesCommentEngineIds(comment, selection).includes(reviewerId));
}
